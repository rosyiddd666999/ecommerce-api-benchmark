use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Instant,
};

use async_trait::async_trait;
use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

use api_rust_axum::{
    app::{build_router, AppState},
    config::BenchmarkConfig,
    models::{
        compute_canonical_order_payload_hash, compute_checkout_tax, CategoryPayload,
        CheckoutOrderPayload, CheckoutOrderRequest, PaginationMetaPayload, PaymentMetadataPayload,
        ProductListQuery, ProductListResponse, ProductPayload,
    },
    store::{AppError, BenchmarkStore},
};

struct InMemoryState {
    products: Vec<ProductPayload>,
    orders: HashMap<(i64, String), (String, CheckoutOrderPayload)>,
    next_id: i64,
}

struct InMemoryBenchmarkStore {
    inner: Mutex<InMemoryState>,
}

impl InMemoryBenchmarkStore {
    fn new() -> Self {
        let products = (1_i64..=25)
            .map(|id| ProductPayload {
                id,
                title: format!("Product {id:05}"),
                slug: format!("product-{id:05}"),
                description: format!("Description for product {id}"),
                price: 100_000 + id * 1_000,
                price_after_discount: None,
                quantity: 1_000_000,
                sold: 0,
                colors: vec!["black".to_string(), "white".to_string()],
                category_id: 1,
                category: CategoryPayload {
                    id: 1,
                    name: "Category 01".to_string(),
                    slug: "category-01".to_string(),
                },
                image_cover_url: Some(format!(
                    "http://localhost:9000/ecommerce/products/{id}/cover.webp"
                )),
                images: vec![],
                ratings_average: None,
                ratings_quantity: 0,
                active: true,
                created_at: "2026-01-01T00:00:00.000Z".to_string(),
                updated_at: "2026-01-01T00:00:00.000Z".to_string(),
            })
            .collect();

        Self {
            inner: Mutex::new(InMemoryState {
                products,
                orders: HashMap::new(),
                next_id: 1,
            }),
        }
    }
}

#[async_trait]
impl BenchmarkStore for InMemoryBenchmarkStore {
    async fn list_products(
        &self,
        query: &ProductListQuery,
    ) -> Result<ProductListResponse, AppError> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::internal("Lock poisoned"))?;
        let filtered: Vec<ProductPayload> = guard
            .products
            .iter()
            .filter(|p| query.category_id.is_none_or(|cid| p.category_id == cid))
            .cloned()
            .collect();
        let total = filtered.len() as i64;
        let offset = ((query.page - 1) * query.limit).max(0) as usize;
        let limit = query.limit.max(1) as usize;
        let page_items = filtered.into_iter().skip(offset).take(limit).collect();
        let total_pages = if total == 0 {
            0
        } else {
            (total + query.limit - 1) / query.limit
        };
        Ok(ProductListResponse {
            data: page_items,
            meta: PaginationMetaPayload {
                page: query.page,
                limit: query.limit,
                total,
                total_pages,
            },
        })
    }

    async fn create_order(
        &self,
        user_id: i64,
        body: &CheckoutOrderRequest,
        idempotency_key: &str,
        payload_hash: &str,
        shipping_flat_idr: i64,
    ) -> Result<CheckoutOrderPayload, AppError> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::internal("Lock poisoned"))?;
        let key = (user_id, idempotency_key.to_string());
        if let Some((stored_hash, stored_order)) = guard.orders.get(&key) {
            if stored_hash != payload_hash {
                return Err(AppError::idempotency_conflict());
            }
            return Ok(stored_order.clone());
        }

        let mut subtotal: i64 = 0;
        for item in &body.items {
            let prod = guard
                .products
                .iter_mut()
                .find(|p| p.id == item.product_id)
                .ok_or_else(|| AppError::not_found("Product not found"))?;
            if item.quantity > prod.quantity {
                return Err(AppError::insufficient_stock("Insufficient stock"));
            }
            prod.quantity -= item.quantity;
            prod.sold += item.quantity;
            subtotal += prod.price_after_discount.unwrap_or(prod.price) * item.quantity;
        }

        let order_id = guard.next_id;
        guard.next_id += 1;
        let tax = compute_checkout_tax(subtotal, 0);
        let total = subtotal + tax + shipping_flat_idr;
        let session_id = format!("cs_mock_{order_id}_rustunit");

        let payload = CheckoutOrderPayload {
            id: order_id,
            status: "pending".to_string(),
            payment_status: "pending".to_string(),
            subtotal,
            discount: 0,
            tax,
            shipping_price: shipping_flat_idr,
            total,
            payment: PaymentMetadataPayload {
                provider: "mock",
                checkout_url: format!(
                    "http://localhost:3001/checkout/mock?session_id={session_id}&order_id={order_id}"
                ),
                session_id,
            },
        };
        guard
            .orders
            .insert(key, (payload_hash.to_string(), payload.clone()));
        Ok(payload)
    }
}

fn make_config(benchmark_mode: bool) -> BenchmarkConfig {
    BenchmarkConfig {
        port: 3000,
        database_url: "mysql://app:app@127.0.0.1:3306/ecommerce".to_string(),
        database_pool_size: 10,
        shipping_flat_idr: 15_000,
        s3_public_url: "http://localhost:9000/ecommerce".to_string(),
        stripe_success_base_url: "http://localhost:3001".to_string(),
        benchmark_mode,
    }
}

async fn read_json(res: axum::response::Response) -> Value {
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

fn sample_order_json(product_id: i64, quantity: i64) -> Value {
    json!({
        "items": [{ "product_id": product_id, "quantity": quantity, "color": "black" }],
        "shipping_address": {
            "recipient": "Benchmark",
            "phone": "0800000000",
            "street": "Jl. Benchmark 1",
            "city": "Bandung",
            "postal_code": "40123",
            "country": "ID"
        }
    })
}

#[test]
fn refuses_benchmark_mode_in_production() {
    let mut env = HashMap::new();
    env.insert("NODE_ENV".to_string(), "production".to_string());
    env.insert("BENCHMARK_MODE".to_string(), "true".to_string());
    let err = BenchmarkConfig::from_map(&env).unwrap_err();
    assert!(err.contains("BENCHMARK_MODE=true is forbidden"));
}

#[test]
fn canonical_hash_and_tax_match_js_contract() {
    assert_eq!(compute_checkout_tax(125, 0), 3);

    let req_a: CheckoutOrderRequest = serde_json::from_value(sample_order_json(1, 2)).unwrap();
    let req_b: CheckoutOrderRequest = serde_json::from_value(json!({
        "items": [{ "product_id": 1, "quantity": 2, "color": " black " }],
        "shipping_address": {
            "recipient": " Benchmark ",
            "phone": "0800000000",
            "street": "Jl. Benchmark 1",
            "city": "Bandung",
            "postal_code": "40123",
            "country": "id"
        },
        "coupon_code": "  "
    }))
    .unwrap();

    assert_eq!(
        compute_canonical_order_payload_hash(&req_a),
        compute_canonical_order_payload_hash(&req_b)
    );
}

#[tokio::test]
async fn rejects_benchmark_header_when_disabled() {
    let router = build_router(AppState {
        config: make_config(false),
        store: Arc::new(InMemoryBenchmarkStore::new()),
        started_at: Instant::now(),
    });

    let res = router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/orders")
                .header("content-type", "application/json")
                .header("x-benchmark-user", "1")
                .header("idempotency-key", "disabled-1")
                .body(Body::from(sample_order_json(1, 1).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    let body = read_json(res).await;
    assert_eq!(body["error"]["code"], "UNAUTHENTICATED");
}

#[tokio::test]
async fn passes_track_a_http_contracts() {
    let router = build_router(AppState {
        config: make_config(true),
        store: Arc::new(InMemoryBenchmarkStore::new()),
        started_at: Instant::now(),
    });

    let health = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(health.status(), StatusCode::OK);
    assert_eq!(read_json(health).await["status"], "ok");

    let list = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/products?category_id=1&page=1&limit=20&sort=id")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list.status(), StatusCode::OK);
    let list_json = read_json(list).await;
    assert_eq!(list_json["data"].as_array().unwrap().len(), 20);
    assert_eq!(list_json["meta"]["total"], 25);

    let bad_query = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/products?limit=999")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_query.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        read_json(bad_query).await["error"]["code"],
        "VALIDATION_ERROR"
    );

    let missing_user = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/orders")
                .header("content-type", "application/json")
                .header("idempotency-key", "k-unauth")
                .body(Body::from(sample_order_json(1, 1).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing_user.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        read_json(missing_user).await["error"]["code"],
        "UNAUTHENTICATED"
    );

    let created = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/orders")
                .header("content-type", "application/json")
                .header("x-benchmark-user", "1")
                .header("idempotency-key", "k-ok")
                .body(Body::from(sample_order_json(1, 2).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::CREATED);
    let created_json = read_json(created).await;
    assert_eq!(created_json["data"]["subtotal"], 202_000);
    assert_eq!(created_json["data"]["tax"], 4_040);
    assert_eq!(created_json["data"]["total"], 221_040);
    let order_id = created_json["data"]["id"].as_i64().unwrap();

    let replay = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/orders")
                .header("content-type", "application/json")
                .header("x-benchmark-user", "1")
                .header("idempotency-key", "k-ok")
                .body(Body::from(sample_order_json(1, 2).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(replay.status(), StatusCode::CREATED);
    assert_eq!(read_json(replay).await["data"]["id"], order_id);

    let conflict = router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/orders")
                .header("content-type", "application/json")
                .header("x-benchmark-user", "1")
                .header("idempotency-key", "k-ok")
                .body(Body::from(sample_order_json(1, 3).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(conflict.status(), StatusCode::CONFLICT);
    assert_eq!(
        read_json(conflict).await["error"]["code"],
        "IDEMPOTENCY_CONFLICT"
    );
}
