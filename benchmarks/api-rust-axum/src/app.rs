use std::{collections::HashMap, sync::Arc, time::Instant};

use axum::{
    extract::{rejection::JsonRejection, FromRequest, Query, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use uuid::Uuid;

use crate::{
    config::BenchmarkConfig,
    models::{
        compute_canonical_order_payload_hash, validate_checkout_request, CheckoutOrderRequest,
        CheckoutOrderResponse, ErrorBody, ErrorDetail, ErrorEnvelope, HealthResponse,
        ProductListQuery, ALLOWED_PRODUCT_SORTS,
    },
    store::{AppError, BenchmarkStore},
};

const APP_VERSION: &str = "0.1.0";
const MAX_IDEMPOTENCY_KEY_LENGTH: usize = 100;

#[derive(Clone)]
pub struct AppState {
    pub config: BenchmarkConfig,
    pub store: Arc<dyn BenchmarkStore>,
    pub started_at: Instant,
}

pub struct ValidJson<T>(pub T);

impl<S, T> FromRequest<S> for ValidJson<T>
where
    axum::Json<T>: FromRequest<S, Rejection = JsonRejection>,
    S: Send + Sync,
{
    type Rejection = (HeaderMap, AppError);

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        let headers = req.headers().clone();
        match axum::Json::<T>::from_request(req, state).await {
            Ok(axum::Json(value)) => Ok(Self(value)),
            Err(rejection) => Err((
                headers,
                AppError::validation(vec![ErrorDetail {
                    path: Some("body".to_string()),
                    message: rejection.body_text(),
                }]),
            )),
        }
    }
}

fn resolve_request_id(headers: &HeaderMap) -> String {
    headers
        .get("x-request-id")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| Uuid::new_v4().to_string())
}

fn app_error_response(headers: &HeaderMap, err: AppError) -> Response {
    let request_id = resolve_request_id(headers);
    let status = StatusCode::from_u16(err.status_code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let body = ErrorEnvelope {
        error: ErrorBody {
            code: err.code.to_string(),
            message: err.message,
            request_id: request_id.clone(),
            details: err.details,
        },
    };
    let mut response = (status, Json(body)).into_response();
    if let Ok(val) = HeaderValue::from_str(&request_id) {
        response.headers_mut().insert("x-request-id", val);
    }
    response
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        app_error_response(&HeaderMap::new(), self)
    }
}

pub fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health_handler))
        .route("/api/v1/products", get(list_products_handler))
        .route("/api/v1/orders", post(create_order_handler))
        .fallback(fallback_handler)
        .with_state(state)
}

async fn fallback_handler(headers: HeaderMap) -> Response {
    app_error_response(&headers, AppError::not_found("Route not found"))
}

async fn health_handler(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        uptime_seconds: state.started_at.elapsed().as_secs(),
        version: APP_VERSION,
    })
}

fn parse_optional_int(
    raw: Option<&String>,
    field: &str,
    min: i64,
    max: Option<i64>,
) -> Result<Option<i64>, AppError> {
    let Some(trimmed) = raw.map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let parsed: i64 = trimmed.parse().map_err(|_| {
        AppError::validation(vec![ErrorDetail {
            path: Some(format!("query.{field}")),
            message: format!("Expected integer >= {min}"),
        }])
    })?;

    if parsed < min || max.is_some_and(|m| parsed > m) {
        let msg = match max {
            Some(m) => format!("Expected integer between {min} and {m}"),
            None => format!("Expected integer >= {min}"),
        };
        return Err(AppError::validation(vec![ErrorDetail {
            path: Some(format!("query.{field}")),
            message: msg,
        }]));
    }
    Ok(Some(parsed))
}

async fn list_products_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(raw_params): Query<HashMap<String, String>>,
) -> Response {
    let result: Result<Response, AppError> = async {
        let page =
            parse_optional_int(raw_params.get("page"), "page", 1, Some(10_000))?.unwrap_or(1);
        let limit =
            parse_optional_int(raw_params.get("limit"), "limit", 1, Some(100))?.unwrap_or(20);
        let category_id =
            parse_optional_int(raw_params.get("category_id"), "category_id", 1, None)?;
        let min_price = parse_optional_int(raw_params.get("min_price"), "min_price", 0, None)?;
        let max_price = parse_optional_int(raw_params.get("max_price"), "max_price", 0, None)?;

        if let (Some(min_p), Some(max_p)) = (min_price, max_price) {
            if min_p > max_p {
                return Err(AppError::validation(vec![ErrorDetail {
                    path: Some("query.min_price".to_string()),
                    message: "min_price cannot exceed max_price".to_string(),
                }]));
            }
        }

        let sort = raw_params
            .get("sort")
            .map(String::as_str)
            .unwrap_or("id")
            .to_string();
        if !ALLOWED_PRODUCT_SORTS.contains(&sort.as_str()) {
            return Err(AppError::validation(vec![ErrorDetail {
                path: Some("query.sort".to_string()),
                message: format!("Unsupported sort '{sort}'"),
            }]));
        }

        let query = ProductListQuery {
            page,
            limit,
            sort,
            category_id,
            min_price,
            max_price,
            q: raw_params.get("q").cloned(),
        };

        let list = state.store.list_products(&query).await?;
        Ok((StatusCode::OK, Json(list)).into_response())
    }
    .await;

    match result {
        Ok(resp) => resp,
        Err(err) => app_error_response(&headers, err),
    }
}

async fn create_order_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    payload: Result<ValidJson<CheckoutOrderRequest>, (HeaderMap, AppError)>,
) -> Response {
    let body = match payload {
        Ok(ValidJson(body)) => body,
        Err((req_headers, err)) => return app_error_response(&req_headers, err),
    };

    let result: Result<Response, AppError> = async {
        if !state.config.benchmark_mode {
            return Err(AppError::unauthenticated());
        }

        let user_id: i64 = headers
            .get("x-benchmark-user")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .and_then(|s| s.parse().ok())
            .filter(|&id| id >= 1)
            .ok_or_else(AppError::unauthenticated)?;

        let idempotency_key = headers
            .get("idempotency-key")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .unwrap_or("");
        if idempotency_key.is_empty() || idempotency_key.len() > MAX_IDEMPOTENCY_KEY_LENGTH {
            return Err(AppError::validation(vec![ErrorDetail {
                path: Some("headers.idempotency-key".to_string()),
                message: format!(
                    "Idempotency-Key header is required (1-{MAX_IDEMPOTENCY_KEY_LENGTH} characters)"
                ),
            }]));
        }

        if let Err(details) = validate_checkout_request(&body) {
            return Err(AppError::validation(details));
        }

        let payload_hash = compute_canonical_order_payload_hash(&body);
        let order = state
            .store
            .create_order(
                user_id,
                &body,
                idempotency_key,
                &payload_hash,
                state.config.shipping_flat_idr,
            )
            .await?;

        Ok((
            StatusCode::CREATED,
            Json(CheckoutOrderResponse { data: order }),
        )
            .into_response())
    }
    .await;

    match result {
        Ok(resp) => resp,
        Err(err) => app_error_response(&headers, err),
    }
}
