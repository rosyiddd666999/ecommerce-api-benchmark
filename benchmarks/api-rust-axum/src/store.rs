use std::collections::{BTreeMap, HashMap};

use async_trait::async_trait;
use chrono::{DateTime, NaiveDateTime, Utc};
use sqlx::{
    mysql::{MySqlConnectOptions, MySqlPoolOptions},
    FromRow, MySql, MySqlPool, QueryBuilder,
};
use std::str::FromStr;
use uuid::Uuid;

use crate::models::{
    compute_checkout_tax, CategoryPayload, CheckoutOrderPayload, CheckoutOrderRequest, ErrorDetail,
    PaginationMetaPayload, PaymentMetadataPayload, ProductListQuery, ProductListResponse,
    ProductPayload,
};

#[derive(Debug)]
pub struct AppError {
    pub status_code: u16,
    pub code: &'static str,
    pub message: String,
    pub details: Option<Vec<ErrorDetail>>,
}

impl AppError {
    pub fn validation(details: Vec<ErrorDetail>) -> Self {
        Self {
            status_code: 400,
            code: "VALIDATION_ERROR",
            message: "Request validation failed".to_string(),
            details: Some(details),
        }
    }

    pub fn unauthenticated() -> Self {
        Self {
            status_code: 401,
            code: "UNAUTHENTICATED",
            message: "Authentication required".to_string(),
            details: None,
        }
    }

    pub fn not_found(msg: impl Into<String>) -> Self {
        Self {
            status_code: 404,
            code: "NOT_FOUND",
            message: msg.into(),
            details: None,
        }
    }

    pub fn insufficient_stock(msg: impl Into<String>) -> Self {
        Self {
            status_code: 409,
            code: "INSUFFICIENT_STOCK",
            message: msg.into(),
            details: None,
        }
    }

    pub fn idempotency_conflict() -> Self {
        Self {
            status_code: 409,
            code: "IDEMPOTENCY_CONFLICT",
            message: "Idempotency-Key was already used with a different checkout payload"
                .to_string(),
            details: None,
        }
    }

    pub fn internal(msg: impl Into<String>) -> Self {
        Self {
            status_code: 500,
            code: "INTERNAL_ERROR",
            message: msg.into(),
            details: None,
        }
    }
}

#[async_trait]
pub trait BenchmarkStore: Send + Sync {
    async fn list_products(
        &self,
        query: &ProductListQuery,
    ) -> Result<ProductListResponse, AppError>;

    async fn create_order(
        &self,
        user_id: i64,
        body: &CheckoutOrderRequest,
        idempotency_key: &str,
        payload_hash: &str,
        shipping_flat_idr: i64,
    ) -> Result<CheckoutOrderPayload, AppError>;
}

#[derive(FromRow)]
struct ProductJoinedRow {
    id: u64,
    title: String,
    slug: String,
    description: String,
    price: i64,
    price_after_discount: Option<i64>,
    quantity: u32,
    sold: u32,
    colors: Option<serde_json::Value>,
    category_id: u64,
    category_name: String,
    category_slug: String,
    image_cover_key: Option<String>,
    images: Option<serde_json::Value>,
    ratings_average: Option<f64>,
    ratings_quantity: u32,
    active: bool,
    created_at: NaiveDateTime,
    updated_at: NaiveDateTime,
}

#[derive(FromRow)]
struct ExistingOrderRow {
    id: u64,
    status: String,
    payment_status: String,
    subtotal: i64,
    discount: i64,
    tax: i64,
    shipping_price: i64,
    total: i64,
    idempotency_payload_hash: Option<String>,
    stripe_session_id: Option<String>,
}

#[derive(FromRow)]
struct LockedProductRow {
    id: u64,
    title: String,
    price: i64,
    price_after_discount: Option<i64>,
    quantity: u32,
    colors: Option<serde_json::Value>,
    active: bool,
}

pub struct MySqlBenchmarkStore {
    pool: MySqlPool,
    s3_public_url: String,
    stripe_success_base_url: String,
}

impl MySqlBenchmarkStore {
    pub async fn connect(
        database_url: &str,
        pool_size: u32,
        s3_public_url: String,
        stripe_success_base_url: String,
    ) -> Result<Self, sqlx::Error> {
        let options = MySqlConnectOptions::from_str(database_url)?;
        let pool = MySqlPoolOptions::new()
            .max_connections(pool_size)
            .min_connections(pool_size)
            .connect_with(options)
            .await?;

        Ok(Self {
            pool,
            s3_public_url: s3_public_url.trim_end_matches('/').to_string(),
            stripe_success_base_url: stripe_success_base_url.trim_end_matches('/').to_string(),
        })
    }

    pub async fn close(&self) {
        self.pool.close().await;
    }

    fn resolve_asset_url(&self, key: Option<String>) -> Option<String> {
        key.map(|k| format!("{}/{}", self.s3_public_url, k.trim_start_matches('/')))
    }

    fn build_payment(&self, order_id: i64, session_id: String) -> PaymentMetadataPayload {
        PaymentMetadataPayload {
            provider: "mock",
            checkout_url: format!(
                "{}/checkout/mock?session_id={}&order_id={}",
                self.stripe_success_base_url, session_id, order_id
            ),
            session_id,
        }
    }

    async fn find_order_by_idempotency(
        &self,
        user_id: i64,
        idempotency_key: &str,
    ) -> Result<Option<ExistingOrderRow>, AppError> {
        sqlx::query_as::<_, ExistingOrderRow>(
            "SELECT id, CAST(status AS CHAR) AS status, CAST(payment_status AS CHAR) AS payment_status, \
                    subtotal, discount, tax, shipping_price, total, \
                    idempotency_payload_hash, stripe_session_id \
             FROM orders \
             WHERE user_id = ? AND idempotency_key = ? \
             LIMIT 1",
        )
        .bind(user_id)
        .bind(idempotency_key)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| AppError::internal(format!("Database query failed: {e}")))
    }

    fn to_order_payload(&self, existing: ExistingOrderRow) -> CheckoutOrderPayload {
        let order_id = existing.id as i64;
        let session_id = existing
            .stripe_session_id
            .unwrap_or_else(|| format!("cs_mock_{order_id}"));
        CheckoutOrderPayload {
            id: order_id,
            status: existing.status,
            payment_status: existing.payment_status,
            subtotal: existing.subtotal,
            discount: existing.discount,
            tax: existing.tax,
            shipping_price: existing.shipping_price,
            total: existing.total,
            payment: self.build_payment(order_id, session_id),
        }
    }
}

fn parse_string_list(val: Option<serde_json::Value>) -> Vec<String> {
    match val {
        Some(serde_json::Value::Array(arr)) => arr
            .into_iter()
            .map(|v| match v {
                serde_json::Value::String(s) => s,
                other => other.to_string(),
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn format_utc(dt: NaiveDateTime) -> String {
    DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc)
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn push_filters<'a>(qb: &mut QueryBuilder<'a, MySql>, query: &'a ProductListQuery) {
    qb.push(" WHERE p.active = 1");
    if let Some(category_id) = query.category_id {
        qb.push(" AND p.category_id = ").push_bind(category_id);
    }
    if let Some(min_price) = query.min_price {
        qb.push(" AND p.price >= ").push_bind(min_price);
    }
    if let Some(max_price) = query.max_price {
        qb.push(" AND p.price <= ").push_bind(max_price);
    }
    if let Some(raw_q) = query.q.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let escaped = raw_q
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        qb.push(" AND p.title LIKE ")
            .push_bind(format!("%{escaped}%"));
    }
}

fn order_by_clause(sort: &str) -> &'static str {
    match sort {
        "-id" => "p.id DESC",
        "created_at" => "p.created_at ASC, p.id ASC",
        "-created_at" => "p.created_at DESC, p.id DESC",
        "price" => "p.price ASC, p.id ASC",
        "-price" => "p.price DESC, p.id DESC",
        "title" => "p.title ASC, p.id ASC",
        "-title" => "p.title DESC, p.id DESC",
        _ => "p.id ASC",
    }
}

fn is_duplicate_entry(err: &sqlx::Error) -> bool {
    err.as_database_error()
        .and_then(|db_err| db_err.code())
        .is_some_and(|code| code == "23000")
}

#[async_trait]
impl BenchmarkStore for MySqlBenchmarkStore {
    async fn list_products(
        &self,
        query: &ProductListQuery,
    ) -> Result<ProductListResponse, AppError> {
        let offset = (query.page - 1) * query.limit;

        let mut list_qb: QueryBuilder<'_, MySql> = QueryBuilder::new(
            "SELECT p.id, p.title, p.slug, p.description, p.price, p.price_after_discount, \
             p.quantity, p.sold, p.colors, p.category_id, \
             c.name AS category_name, c.slug AS category_slug, \
             p.image_cover_key, p.images, CAST(p.ratings_average AS DOUBLE) AS ratings_average, \
             p.ratings_quantity, p.active, p.created_at, p.updated_at \
             FROM products p \
             INNER JOIN categories c ON c.id = p.category_id",
        );
        push_filters(&mut list_qb, query);
        list_qb
            .push(" ORDER BY ")
            .push(order_by_clause(&query.sort));
        list_qb
            .push(" LIMIT ")
            .push_bind(query.limit)
            .push(" OFFSET ")
            .push_bind(offset);

        let mut count_qb: QueryBuilder<'_, MySql> =
            QueryBuilder::new("SELECT COUNT(*) AS total FROM products p");
        push_filters(&mut count_qb, query);

        let (rows, total) = tokio::try_join!(
            list_qb
                .build_query_as::<ProductJoinedRow>()
                .fetch_all(&self.pool),
            count_qb.build_query_scalar::<i64>().fetch_one(&self.pool),
        )
        .map_err(|e| AppError::internal(format!("Database query failed: {e}")))?;

        let data: Vec<ProductPayload> = rows
            .into_iter()
            .map(|r| {
                let images = parse_string_list(r.images)
                    .into_iter()
                    .map(|k| self.resolve_asset_url(Some(k.clone())).unwrap_or(k))
                    .collect();
                ProductPayload {
                    id: r.id as i64,
                    title: r.title,
                    slug: r.slug,
                    description: r.description,
                    price: r.price,
                    price_after_discount: r.price_after_discount,
                    quantity: i64::from(r.quantity),
                    sold: i64::from(r.sold),
                    colors: parse_string_list(r.colors),
                    category_id: r.category_id as i64,
                    category: CategoryPayload {
                        id: r.category_id as i64,
                        name: r.category_name,
                        slug: r.category_slug,
                    },
                    image_cover_url: self.resolve_asset_url(r.image_cover_key),
                    images,
                    ratings_average: r.ratings_average,
                    ratings_quantity: i64::from(r.ratings_quantity),
                    active: r.active,
                    created_at: format_utc(r.created_at),
                    updated_at: format_utc(r.updated_at),
                }
            })
            .collect();

        let total_pages = if total == 0 {
            0
        } else {
            (total + query.limit - 1) / query.limit
        };

        Ok(ProductListResponse {
            data,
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
        if let Some(existing) = self
            .find_order_by_idempotency(user_id, idempotency_key)
            .await?
        {
            if existing.idempotency_payload_hash.as_deref() != Some(payload_hash) {
                return Err(AppError::idempotency_conflict());
            }
            return Ok(self.to_order_payload(existing));
        }

        let mut requested_by_product: BTreeMap<i64, i64> = BTreeMap::new();
        for item in &body.items {
            *requested_by_product.entry(item.product_id).or_insert(0) += item.quantity;
        }
        let sorted_ids: Vec<i64> = requested_by_product.keys().copied().collect();

        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(|e| AppError::internal(format!("Failed to start transaction: {e}")))?;

        let user_exists = sqlx::query_scalar::<_, u64>("SELECT id FROM users WHERE id = ? LIMIT 1")
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| AppError::internal(format!("Database query failed: {e}")))?;
        if user_exists.is_none() {
            return Err(AppError::not_found("User not found"));
        }

        let mut lock_qb: QueryBuilder<'_, MySql> = QueryBuilder::new(
            "SELECT id, title, price, price_after_discount, quantity, colors, active \
             FROM products WHERE id IN (",
        );
        let mut separated = lock_qb.separated(", ");
        for id in &sorted_ids {
            separated.push_bind(*id);
        }
        separated.push_unseparated(") ORDER BY id ASC FOR UPDATE");

        let locked_products = lock_qb
            .build_query_as::<LockedProductRow>()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| AppError::internal(format!("Database lock query failed: {e}")))?;

        let product_map: HashMap<i64, LockedProductRow> = locked_products
            .into_iter()
            .map(|p| (p.id as i64, p))
            .collect();

        for product_id in &sorted_ids {
            let Some(product) = product_map.get(product_id) else {
                return Err(AppError::not_found("Product not found"));
            };
            if !product.active {
                return Err(AppError::not_found("Product not found"));
            }
            let needed = requested_by_product[product_id];
            let avail = i64::from(product.quantity);
            if needed > avail {
                return Err(AppError::insufficient_stock(format!(
                    "Insufficient stock for product {product_id}: requested {needed}, available {avail}"
                )));
            }
        }

        struct PreparedLine {
            product_id: i64,
            product_title: String,
            quantity: i64,
            color: Option<String>,
            unit_price: i64,
            line_total: i64,
        }

        let mut subtotal: i64 = 0;
        let mut prepared_lines = Vec::with_capacity(body.items.len());
        for (idx, item) in body.items.iter().enumerate() {
            let product = &product_map[&item.product_id];
            let color = item
                .color
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let avail_colors = parse_string_list(product.colors.clone());
            if let Some(ref c) = color {
                if !avail_colors.is_empty() && !avail_colors.iter().any(|allowed| allowed == c) {
                    return Err(AppError::validation(vec![ErrorDetail {
                        path: Some(format!("body.items.{idx}.color")),
                        message: format!(
                            "Color '{c}' is not available for product {}",
                            item.product_id
                        ),
                    }]));
                }
            }

            let unit_price = product.price_after_discount.unwrap_or(product.price);
            let line_total = unit_price * item.quantity;
            subtotal += line_total;

            prepared_lines.push(PreparedLine {
                product_id: item.product_id,
                product_title: product.title.clone(),
                quantity: item.quantity,
                color,
                unit_price,
                line_total,
            });
        }

        let discount = 0;
        let tax = compute_checkout_tax(subtotal, discount);
        let shipping_price = shipping_flat_idr;
        let total = subtotal + tax + shipping_price;

        for product_id in &sorted_ids {
            let dec = requested_by_product[product_id];
            sqlx::query(
                "UPDATE products SET quantity = quantity - ?, sold = sold + ? WHERE id = ?",
            )
            .bind(dec)
            .bind(dec)
            .bind(*product_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| AppError::internal(format!("Stock update failed: {e}")))?;
        }

        let shipping_json = serde_json::to_string(&body.shipping_address)
            .map_err(|e| AppError::internal(format!("JSON serialization failed: {e}")))?;

        let insert_res = sqlx::query(
            "INSERT INTO orders \
             (user_id, status, payment_status, subtotal, discount, tax, shipping_price, total, \
              shipping_address, idempotency_key, idempotency_payload_hash) \
             VALUES (?, 'pending', 'pending', ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(user_id)
        .bind(subtotal)
        .bind(discount)
        .bind(tax)
        .bind(shipping_price)
        .bind(total)
        .bind(shipping_json)
        .bind(idempotency_key)
        .bind(payload_hash)
        .execute(&mut *tx)
        .await;

        let order_id = match insert_res {
            Ok(res) => res.last_insert_id() as i64,
            Err(err) if is_duplicate_entry(&err) => {
                drop(tx);
                if let Some(raced) = self
                    .find_order_by_idempotency(user_id, idempotency_key)
                    .await?
                {
                    if raced.idempotency_payload_hash.as_deref() != Some(payload_hash) {
                        return Err(AppError::idempotency_conflict());
                    }
                    return Ok(self.to_order_payload(raced));
                }
                return Err(AppError::internal("Duplicate idempotency race failed"));
            }
            Err(err) => return Err(AppError::internal(format!("Order insert failed: {err}"))),
        };

        let suffix = Uuid::new_v4().simple().to_string();
        let session_id = format!("cs_mock_{order_id}_{}", &suffix[..12]);

        sqlx::query("UPDATE orders SET stripe_session_id = ? WHERE id = ?")
            .bind(&session_id)
            .bind(order_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| AppError::internal(format!("Order session update failed: {e}")))?;

        let mut items_qb: QueryBuilder<'_, MySql> = QueryBuilder::new(
            "INSERT INTO order_items \
             (order_id, product_id, product_title, quantity, color, unit_price, line_total) ",
        );
        items_qb.push_values(prepared_lines, |mut b, line| {
            b.push_bind(order_id)
                .push_bind(line.product_id)
                .push_bind(line.product_title)
                .push_bind(line.quantity)
                .push_bind(line.color)
                .push_bind(line.unit_price)
                .push_bind(line.line_total);
        });
        items_qb
            .build()
            .execute(&mut *tx)
            .await
            .map_err(|e| AppError::internal(format!("Order items insert failed: {e}")))?;

        let outbox_payload = serde_json::json!({
            "order_id": order_id,
            "user_id": user_id,
            "subtotal": subtotal,
            "discount": discount,
            "tax": tax,
            "shipping_price": shipping_price,
            "total": total,
        })
        .to_string();
        sqlx::query("INSERT INTO outbox (topic, payload) VALUES ('email.order_created', ?)")
            .bind(outbox_payload)
            .execute(&mut *tx)
            .await
            .map_err(|e| AppError::internal(format!("Outbox insert failed: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::internal(format!("Transaction commit failed: {e}")))?;

        Ok(CheckoutOrderPayload {
            id: order_id,
            status: "pending".to_string(),
            payment_status: "pending".to_string(),
            subtotal,
            discount,
            tax,
            shipping_price,
            total,
            payment: self.build_payment(order_id, session_id),
        })
    }
}
