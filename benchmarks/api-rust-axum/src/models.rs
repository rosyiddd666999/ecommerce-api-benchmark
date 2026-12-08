use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const ALLOWED_PRODUCT_SORTS: &[&str] = &[
    "id",
    "-id",
    "created_at",
    "-created_at",
    "price",
    "-price",
    "title",
    "-title",
];

#[derive(Clone, Debug, Serialize)]
pub struct ErrorDetail {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ErrorBody {
    pub code: String,
    pub message: String,
    pub request_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Vec<ErrorDetail>>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ErrorEnvelope {
    pub error: ErrorBody,
}

#[derive(Clone, Debug, Serialize)]
pub struct HealthResponse {
    pub status: &'static str,
    pub uptime_seconds: u64,
    pub version: &'static str,
}

#[derive(Clone, Debug, Serialize)]
pub struct CategoryPayload {
    pub id: i64,
    pub name: String,
    pub slug: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ProductPayload {
    pub id: i64,
    pub title: String,
    pub slug: String,
    pub description: String,
    pub price: i64,
    pub price_after_discount: Option<i64>,
    pub quantity: i64,
    pub sold: i64,
    pub colors: Vec<String>,
    pub category_id: i64,
    pub category: CategoryPayload,
    pub image_cover_url: Option<String>,
    pub images: Vec<String>,
    pub ratings_average: Option<f64>,
    pub ratings_quantity: i64,
    pub active: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct PaginationMetaPayload {
    pub page: i64,
    pub limit: i64,
    pub total: i64,
    pub total_pages: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct ProductListResponse {
    pub data: Vec<ProductPayload>,
    pub meta: PaginationMetaPayload,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ShippingAddressInput {
    pub recipient: String,
    pub phone: String,
    pub street: String,
    pub city: String,
    pub postal_code: String,
    pub country: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CheckoutItemInput {
    pub product_id: i64,
    pub quantity: i64,
    pub color: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CheckoutOrderRequest {
    pub items: Vec<CheckoutItemInput>,
    pub shipping_address: ShippingAddressInput,
    pub coupon_code: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct PaymentMetadataPayload {
    pub provider: &'static str,
    pub checkout_url: String,
    pub session_id: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct CheckoutOrderPayload {
    pub id: i64,
    pub status: String,
    pub payment_status: String,
    pub subtotal: i64,
    pub discount: i64,
    pub tax: i64,
    pub shipping_price: i64,
    pub total: i64,
    pub payment: PaymentMetadataPayload,
}

#[derive(Clone, Debug, Serialize)]
pub struct CheckoutOrderResponse {
    pub data: CheckoutOrderPayload,
}

#[derive(Clone, Debug)]
pub struct ProductListQuery {
    pub page: i64,
    pub limit: i64,
    pub sort: String,
    pub category_id: Option<i64>,
    pub min_price: Option<i64>,
    pub max_price: Option<i64>,
    pub q: Option<String>,
}

pub fn compute_checkout_tax(subtotal: i64, discount: i64) -> i64 {
    let taxable = (subtotal - discount).max(0);
    (taxable * 2 + 50) / 100
}

#[derive(Serialize)]
struct CanonicalItem<'a> {
    product_id: i64,
    quantity: i64,
    color: Option<&'a str>,
}

#[derive(Serialize)]
struct CanonicalAddress<'a> {
    recipient: &'a str,
    phone: &'a str,
    street: &'a str,
    city: &'a str,
    postal_code: &'a str,
    country: String,
}

#[derive(Serialize)]
struct CanonicalOrderPayload<'a> {
    mode: &'static str,
    items: Vec<CanonicalItem<'a>>,
    shipping_address: CanonicalAddress<'a>,
    coupon_code: Option<String>,
}

pub fn compute_canonical_order_payload_hash(req: &CheckoutOrderRequest) -> String {
    let items: Vec<CanonicalItem<'_>> = req
        .items
        .iter()
        .map(|item| CanonicalItem {
            product_id: item.product_id,
            quantity: item.quantity,
            color: item
                .color
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty()),
        })
        .collect();

    let coupon = req
        .coupon_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_uppercase());

    let canonical = CanonicalOrderPayload {
        mode: "direct",
        items,
        shipping_address: CanonicalAddress {
            recipient: req.shipping_address.recipient.trim(),
            phone: req.shipping_address.phone.trim(),
            street: req.shipping_address.street.trim(),
            city: req.shipping_address.city.trim(),
            postal_code: req.shipping_address.postal_code.trim(),
            country: req.shipping_address.country.trim().to_ascii_uppercase(),
        },
        coupon_code: coupon,
    };

    let serialized = serde_json::to_string(&canonical).unwrap_or_default();
    let digest = Sha256::digest(serialized.as_bytes());
    hex::encode(digest)
}

pub fn validate_checkout_request(req: &CheckoutOrderRequest) -> Result<(), Vec<ErrorDetail>> {
    let mut details = Vec::new();
    if req.items.is_empty() || req.items.len() > 50 {
        details.push(ErrorDetail {
            path: Some("body.items".to_string()),
            message: "items must contain between 1 and 50 lines".to_string(),
        });
    }
    for (idx, item) in req.items.iter().enumerate() {
        if item.product_id < 1 {
            details.push(ErrorDetail {
                path: Some(format!("body.items.{idx}.product_id")),
                message: "product_id must be >= 1".to_string(),
            });
        }
        if item.quantity < 1 || item.quantity > 100 {
            details.push(ErrorDetail {
                path: Some(format!("body.items.{idx}.quantity")),
                message: "quantity must be between 1 and 100".to_string(),
            });
        }
        if let Some(color) = &item.color {
            if color.chars().count() > 50 {
                details.push(ErrorDetail {
                    path: Some(format!("body.items.{idx}.color")),
                    message: "color max length is 50".to_string(),
                });
            }
        }
    }

    let addr = &req.shipping_address;
    check_len(
        &addr.recipient,
        2,
        150,
        "body.shipping_address.recipient",
        &mut details,
    );
    check_len(
        &addr.phone,
        8,
        32,
        "body.shipping_address.phone",
        &mut details,
    );
    check_len(
        &addr.street,
        3,
        255,
        "body.shipping_address.street",
        &mut details,
    );
    check_len(
        &addr.city,
        2,
        100,
        "body.shipping_address.city",
        &mut details,
    );
    check_len(
        &addr.postal_code,
        3,
        20,
        "body.shipping_address.postal_code",
        &mut details,
    );
    check_len(
        &addr.country,
        2,
        2,
        "body.shipping_address.country",
        &mut details,
    );

    if let Some(code) = &req.coupon_code {
        if code.chars().count() > 50 {
            details.push(ErrorDetail {
                path: Some("body.coupon_code".to_string()),
                message: "coupon_code max length is 50".to_string(),
            });
        }
    }

    if details.is_empty() {
        Ok(())
    } else {
        Err(details)
    }
}

fn check_len(value: &str, min: usize, max: usize, path: &str, details: &mut Vec<ErrorDetail>) {
    let len = value.chars().count();
    if len < min || len > max {
        details.push(ErrorDetail {
            path: Some(path.to_string()),
            message: format!("Expected string length between {min} and {max}"),
        });
    }
}
