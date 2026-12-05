# 07 — API Contract (v1)

This document is the frozen contract for the v1 rewrite. Implementations and
tests must follow it. If a change is required, update this document through a PR
and, if the change is architectural, add an ADR.

## 1. Conventions

| Item | Rule |
|---|---|
| Base path | `/api/v1` |
| JSON casing | `snake_case` for request and response fields |
| Content type | `application/json` except file uploads |
| Timestamps | ISO 8601 UTC, e.g. `2026-01-31T12:00:00.000Z` |
| Money | Integer in IDR, no decimals |
| IDs | Positive integers serialized as JSON numbers |
| Request ID | `X-Request-Id` response header; echo a safe incoming value (`[A-Za-z0-9._-]{1,100}`) or generate one |
| Versioning | Path version `/api/v1`; breaking change requires `/api/v2` |
| OpenAPI | `/openapi.json`; UI at `/docs` |
| Health | `/health` liveness; `/ready` readiness; `/metrics` Prometheus |

## 2. Response envelopes

### Success

Single resource:

```json
{
  "data": {
    "id": 1,
    "name": "Example"
  }
}
```

List:

```json
{
  "data": [],
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 10000,
    "total_pages": 500
  }
}
```

### Error

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "request_id": "req_01J...",
    "details": [
      {
        "path": "body.email",
        "message": "Invalid email"
      }
    ]
  }
}
```

Rules:

- `code` is stable and machine-readable.
- `message` is safe for clients.
- `request_id` always present.
- `details` is optional and only for validation or conflict details.
- Never return stack traces, SQL errors, or secrets.

## 3. Error codes

| HTTP | Code | Meaning |
|---:|---|---|
| 400 | `VALIDATION_ERROR` | Invalid body, query, params, or headers |
| 401 | `UNAUTHENTICATED` | Missing or invalid access token |
| 401 | `TOKEN_EXPIRED` | Access token expired |
| 401 | `INVALID_REFRESH_TOKEN` | Refresh token invalid, expired, or revoked |
| 403 | `FORBIDDEN` | Authenticated but not allowed |
| 404 | `NOT_FOUND` | Resource does not exist or is not visible to the caller |
| 409 | `CONFLICT` | Duplicate resource or state conflict |
| 409 | `INSUFFICIENT_STOCK` | Requested quantity exceeds available stock |
| 409 | `COUPON_INVALID` | Coupon inactive, expired, exhausted, or not applicable |
| 409 | `IDEMPOTENCY_CONFLICT` | Same idempotency key used with a different payload |
| 422 | `UNPROCESSABLE` | Semantically invalid state transition |
| 429 | `RATE_LIMITED` | Rate limit exceeded |
| 500 | `INTERNAL_ERROR` | Unexpected server error |
| 503 | `SERVICE_UNAVAILABLE` | Dependency unavailable |

## 4. Authentication

### Tokens

- Access token: JWT, 15 minutes, sent as `Authorization: Bearer <token>`. Includes
  a `sid` (UUID session ID) claim linked to `refresh_tokens.session_id`.
- Refresh token: opaque or JWT, 7 days, rotated on every refresh while keeping
  the same `session_id` for that login session.
- Refresh token hash is stored in `refresh_tokens`; raw tokens are never stored.
- The refresh token is set as an `HttpOnly`, `Secure` (production),
  `SameSite=Lax`, `Path=/api/v1/auth` cookie named `refresh_token`, with a
  7-day `Max-Age`.
- The login/refresh response also returns the refresh token in the body for
  mobile clients. Web clients should rely on the cookie.
- Logout revokes all active refresh tokens matching `(user_id, sid)` from the
  verified access token; logout-all revokes all user tokens (optional v1.1).

### Roles

| Role | Capabilities |
|---|---|
| `customer` | Own profile, cart, orders, reviews, coupon validation |
| `admin` | All customer capabilities plus catalog, media, coupons, and order status |

### Headers

```http
Authorization: Bearer <access_token>
Content-Type: application/json
Idempotency-Key: <uuid>          # required for POST /orders
X-Request-Id: <optional uuid>    # optional; server generates if absent
```

## 5. Rate limits

| Scope | Default limit | Env override | Key |
|---|---:|---|---|
| `/auth/*` | 10 requests / minute | `RATE_LIMIT_AUTH_MAX` | IP |
| `POST /orders` | 30 requests / minute | `RATE_LIMIT_ORDERS_MAX` | User ID |
| `GET /products*` | 120 requests / minute | `RATE_LIMIT_PRODUCTS_MAX` | IP |
| Other authenticated routes | 300 requests / minute | `RATE_LIMIT_API_MAX` | User ID |

Response headers:

```text
X-RateLimit-Limit: 120
X-RateLimit-Remaining: 119
X-RateLimit-Reset: 1730000000
Retry-After: 30
```

`429` body uses the standard error envelope with `code: RATE_LIMITED`.

## 6. Pagination, filtering, sorting

### Query parameters

| Parameter | Default | Rules |
|---|---|---|
| `page` | `1` | Integer ≥ 1 |
| `limit` | `20` | Integer 1–100 |
| `sort` | `-created_at` | Allowed: `id`, `created_at`, `price`, `title`; prefix `-` for descending |
| `category_id` | none | Positive integer |
| `min_price` | none | Integer ≥ 0 |
| `max_price` | none | Integer ≥ 0; must be ≥ `min_price` |
| `q` | none | Search title; optional v1.1 |

Invalid query parameters return `400 VALIDATION_ERROR`.

## 7. Auth endpoints

### POST `/api/v1/auth/register`

Auth: public.

Request:

```json
{
  "name": "Budi Santoso",
  "email": "budi@example.com",
  "password": "CorrectHorseBatteryStaple1!",
  "phone": "081234567890"
}
```

Rules:

- `name`: 2–150 characters.
- `email`: valid, unique, lowercased.
- `password`: minimum 12 characters, at least one letter and one number; hash
  with Argon2id, never store plaintext.
- `phone`: optional, 8–32 characters.
- Role is always `customer`; never accept `role` from the client.

Response `201`:

```json
{
  "data": {
    "user": {
      "id": 1,
      "name": "Budi Santoso",
      "email": "budi@example.com",
      "role": "customer",
      "active": true,
      "created_at": "2026-01-31T12:00:00.000Z"
    },
    "access_token": "<jwt>",
    "refresh_token": "<token>"
  }
}
```

### POST `/api/v1/auth/login`

Auth: public.

Request:

```json
{
  "email": "budi@example.com",
  "password": "CorrectHorseBatteryStaple1!"
}
```

Response `200`: same shape as register. Invalid credentials return `401
UNAUTHENTICATED` with a generic message.

### POST `/api/v1/auth/refresh`

Auth: refresh cookie or body token.

Request (mobile):

```json
{
  "refresh_token": "<token>"
}
```

Response `200`:

```json
{
  "data": {
    "access_token": "<jwt>",
    "refresh_token": "<new-token>"
  }
}
```

The old refresh token is revoked. Reuse of a revoked token returns `401
INVALID_REFRESH_TOKEN`.

### POST `/api/v1/auth/logout`

Auth: access token.

Uses `(user_id, sid)` from the verified access token to revoke active refresh
tokens for the current session and clears the `refresh_token` cookie. No
request body is required (works identically for web and mobile clients).
Idempotent if the session is already revoked.

Response `204`.

### GET `/api/v1/auth/me`

Auth: access token.

Response `200`:

```json
{
  "data": {
    "id": 1,
    "name": "Budi Santoso",
    "email": "budi@example.com",
    "phone": "081234567890",
    "role": "customer",
    "active": true,
    "addresses": [],
    "created_at": "2026-01-31T12:00:00.000Z"
  }
}
```

## 8. User endpoints

v1 only exposes the authenticated user's own profile. Admin user CRUD is deferred
to v1.1.

| Method | Path | Auth | Description |
|---|---|---|---|
| PATCH | `/api/v1/users/me` | customer/admin | Update own name, phone, addresses |

Rules:

- Never return `password`, `password_hash`, or reset tokens.
- Email changes require a separate verification flow (v1.1).
- Role and `active` changes are not available through the API in v1. Use the
  database or a future admin endpoint.
- Deactivating a user does not remove order history.

Address object stored in `addresses`:

```json
{
  "recipient": "Budi Santoso",
  "phone": "081234567890",
  "street": "Jl. Contoh No. 1",
  "city": "Bandung",
  "postal_code": "40123",
  "country": "ID",
  "is_default": true
}
```

Maximum 10 addresses. If the array is non-empty, exactly one address must have
`is_default = true`. Checkout uses the default address when `shipping_address` is
omitted.

## 9. Category endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/categories` | public | List categories |
| GET | `/api/v1/categories/:id` | public | Get category |
| POST | `/api/v1/categories` | admin | Create category |
| PATCH | `/api/v1/categories/:id` | admin | Update category |
| DELETE | `/api/v1/categories/:id` | admin | Delete if no products reference it |

Category shape:

```json
{
  "id": 1,
  "name": "Elektronik",
  "slug": "elektronik",
  "image_url": "http://localhost:9000/ecommerce/categories/1.webp",
  "created_at": "2026-01-31T12:00:00.000Z",
  "updated_at": "2026-01-31T12:00:00.000Z"
}
```

## 10. Product endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/products` | public | List with pagination/filter/sort |
| GET | `/api/v1/products/:id` | public | Get product |
| POST | `/api/v1/products` | admin | Create product |
| PATCH | `/api/v1/products/:id` | admin | Update product |
| DELETE | `/api/v1/products/:id` | admin | Deactivate product (soft delete) |
| POST | `/api/v1/products/:id/images/presign` | admin | Get presigned PUT URL |
| POST | `/api/v1/products/:id/images/confirm` | admin | Confirm uploaded object |
| DELETE | `/api/v1/products/:id/images` | admin | Remove gallery image by object key |

Product shape:

```json
{
  "id": 1,
  "title": "Smartphone X200",
  "slug": "smartphone-x200",
  "description": "Smartphone X200 dengan layar 6.5 inch...",
  "price": 3500000,
  "price_after_discount": 3200000,
  "quantity": 50,
  "sold": 0,
  "colors": ["black", "white"],
  "category_id": 1,
  "category": {
    "id": 1,
    "name": "Elektronik",
    "slug": "elektronik"
  },
  "image_cover_url": "http://localhost:9000/ecommerce/products/1/cover.webp",
  "images": [],
  "ratings_average": 4.5,
  "ratings_quantity": 10,
  "active": true,
  "created_at": "2026-01-31T12:00:00.000Z",
  "updated_at": "2026-01-31T12:00:00.000Z"
}
```

`images` is an array of public URLs; the database stores only object keys.
`image_cover_url` is null when no cover exists.

Create/update rules:

- `title`: 3–200 characters.
- `description`: 20–5000 characters.
- `price`: integer, 0–200,000,000.
- `price_after_discount`: optional integer, 0–`price`, or null.
- `quantity`: integer ≥ 0.
- `sold` is read-only.
- `active`: optional boolean on admin update; `DELETE` sets it to false.
- `category_id`: must exist.
- `colors`: optional array of strings.
- `image_cover_key`: set by the presign/confirm flow, not directly by the client.
- Slug is generated from the title and must be unique. If it collides, append a
  numeric suffix.

### Presign request

```json
{
  "content_type": "image/webp",
  "file_name": "cover.webp"
}
```

Allowed content types: `image/jpeg`, `image/png`, `image/webp`. Maximum
upload size is 5 MB. The presigned PUT URL expires in 15 minutes.

Response `200`:

```json
{
  "data": {
    "upload_url": "http://localhost:9000/ecommerce/...",
    "object_key": "products/1/cover-<uuid>.webp",
    "expires_in": 900,
    "method": "PUT"
  }
}
```

### Confirm request

```json
{
  "object_key": "products/1/cover-<uuid>.webp",
  "kind": "cover"
}
```

The server verifies the object exists, starts with `products/{product_id}/`,
checks size and content type, and stores the key in the product. `kind` is
`cover` or `gallery`. A product has one cover and at most 5 gallery images.

### Remove image request

```json
{
  "object_key": "products/1/cover-<uuid>.webp"
}
```

Removing the current cover clears `image_cover_key`. Removing a gallery key
removes it from `images`. The object itself is deleted by the maintenance job,
not by this request.

## 11. Cart endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/cart` | customer | Get current cart |
| POST | `/api/v1/cart/items` | customer | Add item |
| PATCH | `/api/v1/cart/items/:id` | customer | Update quantity |
| DELETE | `/api/v1/cart/items/:id` | customer | Remove item |
| DELETE | `/api/v1/cart` | customer | Clear cart |

Add item request:

```json
{
  "product_id": 1,
  "quantity": 2,
  "color": "black"
}
```

Rules:

- Quantity must be ≥ 1.
- The product must be active and have enough stock.
- If `product.colors` is non-empty and `color` is provided, `color` must be one
  of `product.colors`.
- Adding the same product/color again increments quantity.
- Effective unit price is `price_after_discount ?? price`. Cart totals are
  computed from current prices; never trust client prices.

Cart response:

```json
{
  "data": {
    "id": 1,
    "items": [
      {
        "id": 10,
        "product_id": 1,
        "title": "Smartphone X200",
        "quantity": 2,
        "color": "black",
        "unit_price": 3200000,
        "line_total": 6400000,
        "available_stock": 50
      }
    ],
    "subtotal": 6400000,
    "total_items": 2
  }
}
```

## 12. Coupon endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/coupons` | admin | List coupons |
| POST | `/api/v1/coupons` | admin | Create coupon |
| PATCH | `/api/v1/coupons/:id` | admin | Update coupon |
| DELETE | `/api/v1/coupons/:id` | admin | Deactivate coupon |
| POST | `/api/v1/coupons/validate` | customer | Preview discount |

Coupon fields:

```json
{
  "code": "HEMAT10",
  "type": "percent",
  "value": 10,
  "min_purchase": 100000,
  "max_discount": 50000,
  "quota": 100,
  "per_user_limit": 1,
  "starts_at": "2026-01-01T00:00:00.000Z",
  "expires_at": "2026-12-31T23:59:59.000Z",
  "active": true
}
```

Validate request:

```json
{
  "code": "HEMAT10"
}
```

Response:

```json
{
  "data": {
    "code": "HEMAT10",
    "discount": 50000,
    "final_total": 6350000,
    "valid": true
  }
}
```

Rules:

- Coupon must be active, within date range, below quota, and the user must not
  exceed `per_user_limit`.
- `percent` discount is `subtotal * value / 100`, capped by `max_discount`.
- `fixed` discount is `value`, capped by `subtotal`.
- Subtotal is computed from the current cart (cart-only preview in v1); never
  trust a client subtotal.
- `final_total` in the preview response is `max(0, subtotal - discount)` before
  tax and shipping.
- Redemption is recorded atomically during checkout, not during validation.

## 13. Order endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/v1/orders` | customer | Checkout |
| GET | `/api/v1/orders` | customer | List own orders |
| GET | `/api/v1/orders/:id` | customer/admin | Get order |
| POST | `/api/v1/orders/:id/cancel` | customer/admin | Cancel pending order |
| PATCH | `/api/v1/orders/:id/status` | admin | Advance order status |
| POST | `/api/v1/webhooks/stripe` | Stripe signature | Payment webhook |

### Checkout request

Requires `Idempotency-Key`.

Two modes:

1. Cart checkout: omit `items`; the current user's cart is used.
2. Direct checkout: provide `items`; used by tests and benchmark.

```json
{
  "items": [
    {
      "product_id": 1,
      "quantity": 1,
      "color": "black"
    }
  ],
  "shipping_address": {
    "recipient": "Budi Santoso",
    "phone": "081234567890",
    "street": "Jl. Contoh No. 1",
    "city": "Bandung",
    "postal_code": "40123",
    "country": "ID"
  },
  "coupon_code": "HEMAT10"
}
```

Rules:

- `items` max 50 lines; quantity per line 1–100.
- Effective unit price is `price_after_discount ?? price`. If `product.colors` is
  non-empty and `color` is provided, `color` must be one of `product.colors`.
- `shipping_address` is required unless the user has a default address.
- Tax is 2% of `max(0, subtotal - discount)`, rounded to the nearest integer.
- Shipping is a flat `SHIPPING_FLAT_IDR` (default 15000); the client cannot set it.
- Total = subtotal − discount + tax + shipping.
- Stock is reserved with `SELECT ... FOR UPDATE` inside a short DB transaction
  that creates `orders`, `order_items`, `coupon_redemptions`, and `outbox` rows
  and commits before any external network call.
- `PaymentGateway.createCheckoutSession(...)` runs outside the DB transaction;
  the resulting `stripe_session_id` is saved afterwards. If session creation
  fails, a compensating transaction cancels the pending order and restores stock.
- Duplicate `Idempotency-Key` with the same canonical payload hash returns the
  original order.
- Duplicate key with a different payload hash returns `409
  IDEMPOTENCY_CONFLICT`.

Response `201`:

```json
{
  "data": {
    "id": 100,
    "status": "pending",
    "payment_status": "pending",
    "subtotal": 3200000,
    "discount": 0,
    "tax": 64000,
    "shipping_price": 15000,
    "total": 3279000,
    "payment": {
      "provider": "stripe",
      "checkout_url": "https://checkout.stripe.com/...",
      "session_id": "cs_test_..."
    }
  }
}
```

For `PAYMENT_PROVIDER=mock`, `payment.checkout_url` may be a local mock URL and
`payment.session_id` is a generated mock ID.

### Order shape

```json
{
  "id": 100,
  "user_id": 1,
  "status": "pending",
  "payment_status": "pending",
  "subtotal": 3200000,
  "discount": 0,
  "tax": 64000,
  "shipping_price": 15000,
  "total": 3279000,
  "shipping_address": {},
  "items": [
    {
      "id": 200,
      "product_id": 1,
      "product_title": "Smartphone X200",
      "quantity": 1,
      "color": "black",
      "unit_price": 3200000,
      "line_total": 3200000
    }
  ],
  "created_at": "2026-01-31T12:00:00.000Z",
  "paid_at": null
}
```

### Order status transitions

```text
pending -> paid -> processing -> shipped -> delivered
pending -> cancelled
pending -> expired
paid -> refunded
processing -> refunded
shipped -> refunded
delivered -> refunded
```

Only admins can move `paid -> processing -> shipped -> delivered`. Customers may
cancel `pending` orders. Refunds are recorded from Stripe webhooks and may occur
from `paid`, `processing`, `shipped`, or `delivered`. A cron job expires
`pending` orders older than 24 hours and restores stock.

### Stripe webhook

Path: `POST /api/v1/webhooks/stripe`

Rules:

- Read the raw body; do not parse it before signature verification.
- Verify `Stripe-Signature` with `STRIPE_WEBHOOK_SECRET`.
- Insert `event_id` into `processed_events` with a unique constraint.
- If the event already exists, return `200` without side effects.
- Process the event in a transaction; enqueue email via outbox.
- Return `200` quickly. Stripe retries on non-2xx.

Supported events:

- `checkout.session.completed` (mark paid only when `payment_status = paid`)
- `payment_intent.succeeded`
- `payment_intent.payment_failed` (set `payment_status = failed`; keep the order
  `pending` until cancellation or expiry)
- `charge.refunded` (set `status = refunded` and `payment_status = refunded`; do
  not restock automatically)

## 14. Review endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/products/:product_id/reviews` | public | List reviews |
| POST | `/api/v1/products/:product_id/reviews` | customer | Create review |
| PATCH | `/api/v1/reviews/:id` | owner | Update own review |
| DELETE | `/api/v1/reviews/:id` | owner/admin | Delete review |

Create request:

```json
{
  "order_item_id": 200,
  "rating": 5,
  "comment": "Barang sesuai deskripsi."
}
```

Rules:

- The order item must belong to the user and its order must be `delivered`.
- One review per order item; unique constraint.
- Rating 1–5.
- Comment optional, max 2000 characters.
- Create, update, and delete recalculate `products.ratings_average` and
  `products.ratings_quantity` synchronously in the same transaction in v1.

## 15. Operational endpoints

### GET `/health`

Liveness. Does not check dependencies.

```json
{
  "status": "ok",
  "uptime_seconds": 123,
  "version": "0.1.0"
}
```

### GET `/ready`

Readiness. Checks MySQL, Redis, and MinIO.

```json
{
  "status": "ok",
  "checks": {
    "mysql": "ok",
    "redis": "ok",
    "minio": "ok"
  }
}
```

Returns `503 SERVICE_UNAVAILABLE` if any dependency is down.

### GET `/metrics`

Prometheus text format. Protect with network policy or a bearer token in
production. Do not expose publicly without authentication.

## 16. Webhook security

- Store `STRIPE_WEBHOOK_SECRET` only on the server.
- Verify the signature over the raw body.
- Reject timestamps older than 5 minutes if the SDK supports tolerance.
- Use the event ID for idempotency, not the order ID.
- Never trust amounts, currency, or user IDs from the webhook without checking
  them against the stored order.
- Log the event ID and type, not the full payload with PII.

## 17. Contract change process

1. Open an issue describing the change and the reason.
2. Update this document.
3. If the change is breaking, add an ADR and plan `/api/v2`.
4. Update OpenAPI schemas and tests.
5. Never change the contract only in code.
