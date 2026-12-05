# 08 — Data Model and Migration Rules

This document defines the canonical database schema for v1. It must match the
Drizzle schema and the API contract. If they differ, this document and the
migration are the source of truth; update the code.

## 1. Conventions

| Item | Rule |
|---|---|
| Database | MySQL 8.4 (LTS) |
| Charset | `utf8mb4` |
| Collation | `utf8mb4_0900_ai_ci` |
| Table names | `snake_case`, plural |
| Column names | `snake_case` |
| Primary keys | `BIGINT UNSIGNED AUTO_INCREMENT` |
| Foreign keys | `<table_singular>_id`, `BIGINT UNSIGNED` |
| Money | `BIGINT` integer IDR |
| Timestamps | `DATETIME(3)`, UTC |
| Booleans | `TINYINT(1)` |
| JSON | MySQL `JSON` |
| Enums | MySQL `ENUM` for small stable sets |
| Soft delete | `users.active`, `products.active`, `coupons.active`; orders are never deleted. Categories are hard-deleted only when unreferenced. |
| Naming | Indexes `idx_<table>_<columns>`, unique `uq_<table>_<columns>` |

Rules:

- Every table has `created_at` and `updated_at` unless it is append-only.
- `updated_at` updates automatically on write.
- Never store plaintext passwords, raw refresh tokens, or payment secrets.
- Store MinIO object keys, not full public URLs, in the database.
- API serialization converts object keys to URLs; do not store environment-
  specific URLs in the database.

## 2. ERD

```mermaid
erDiagram
    users ||--o{ refresh_tokens : has
    users ||--o| carts : owns
    users ||--o{ orders : places
    users ||--o{ reviews : writes
    users ||--o{ coupon_redemptions : redeems

    categories ||--o{ products : contains
    products ||--o{ cart_items : added_to
    products ||--o{ order_items : sold_as
    products ||--o{ reviews : receives

    carts ||--o{ cart_items : contains
    orders ||--o{ order_items : contains
    orders ||--o| coupon_redemptions : uses
    coupons ||--o{ coupon_redemptions : applied_to

    order_items ||--o| reviews : verified_by

    users {
        bigint id PK
        varchar name
        varchar email UK
        varchar password_hash
        enum role
        boolean active
        json addresses
    }

    refresh_tokens {
        bigint id PK
        bigint user_id FK
        char session_id
        varchar token_hash UK
        datetime expires_at
        datetime revoked_at
        bigint replaced_by_id FK
    }

    categories {
        bigint id PK
        varchar name UK
        varchar slug UK
        varchar image_key
    }

    products {
        bigint id PK
        bigint category_id FK
        varchar title
        varchar slug UK
        text description
        bigint price
        bigint price_after_discount
        int quantity
        int sold
        json colors
        varchar image_cover_key
        json images
        decimal ratings_average
        int ratings_quantity
        boolean active
    }

    carts {
        bigint id PK
        bigint user_id FK
    }

    cart_items {
        bigint id PK
        bigint cart_id FK
        bigint product_id FK
        int quantity
        varchar color
    }

    coupons {
        bigint id PK
        varchar code UK
        enum type
        bigint value
        bigint min_purchase
        bigint max_discount
        int quota
        int per_user_limit
        datetime starts_at
        datetime expires_at
        boolean active
    }

    coupon_redemptions {
        bigint id PK
        bigint coupon_id FK
        bigint user_id FK
        bigint order_id FK
        bigint discount
    }

    orders {
        bigint id PK
        bigint user_id FK
        enum status
        enum payment_status
        bigint subtotal
        bigint discount
        bigint tax
        bigint shipping_price
        bigint total
        json shipping_address
        bigint coupon_id FK
        varchar idempotency_key
        char idempotency_payload_hash
        varchar stripe_session_id
        varchar stripe_payment_intent_id
        datetime paid_at
        datetime cancelled_at
        datetime expired_at
        datetime delivered_at
    }

    order_items {
        bigint id PK
        bigint order_id FK
        bigint product_id FK
        varchar product_title
        int quantity
        varchar color
        bigint unit_price
        bigint line_total
    }

    reviews {
        bigint id PK
        bigint product_id FK
        bigint user_id FK
        bigint order_item_id FK
        int rating
        text comment
    }

    processed_events {
        bigint id PK
        varchar event_id UK
        varchar type
        datetime processed_at
    }

    outbox {
        bigint id PK
        varchar topic
        json payload
        enum status
        int attempts
        datetime available_at
        datetime processed_at
        text last_error
    }
```

## 3. Tables

### `users`

| Column | Type | Null | Default | Notes |
|---|---|---:|---|---|
| `id` | BIGINT UNSIGNED | no | auto | PK |
| `name` | VARCHAR(150) | no | | |
| `email` | VARCHAR(200) | no | | unique, lowercased |
| `phone` | VARCHAR(32) | yes | null | |
| `password_hash` | VARCHAR(255) | no | | Argon2id, PHC string |
| `role` | ENUM('customer','admin') | no | 'customer' | |
| `active` | TINYINT(1) | no | 1 | |
| `addresses` | JSON | yes | null | array of address objects; max 10, one default |
| `password_changed_at` | DATETIME(3) | yes | null | |
| `created_at` | DATETIME(3) | no | now | |
| `updated_at` | DATETIME(3) | no | now | |

Indexes:

- `uq_users_email (email)`
- `idx_users_role_active (role, active)`

Rules:

- Hash passwords with Argon2id via `Bun.password.hash` using
  `memoryCost = 19456`, `timeCost = 2`, and `algorithm = "argon2id"`.
- Verify with `Bun.password.verify`; never compare hashes manually.
- Never expose `password_hash`.
- Login errors are generic; do not reveal whether the email exists.
- Deactivating a user does not delete orders.

### `refresh_tokens`

| Column | Type | Null | Default | Notes |
|---|---|---:|---|---|
| `id` | BIGINT UNSIGNED | no | auto | PK |
| `user_id` | BIGINT UNSIGNED | no | | FK users.id, cascade delete |
| `session_id` | CHAR(36) | no | | UUID matching access JWT `sid` claim |
| `token_hash` | CHAR(64) | no | | SHA-256 of raw token |
| `expires_at` | DATETIME(3) | no | | |
| `revoked_at` | DATETIME(3) | yes | null | |
| `replaced_by_id` | BIGINT UNSIGNED | yes | null | FK refresh_tokens.id |
| `user_agent` | VARCHAR(255) | yes | null | |
| `ip` | VARCHAR(45) | yes | null | |
| `created_at` | DATETIME(3) | no | now | |

Indexes:

- `uq_refresh_tokens_token_hash (token_hash)`
- `idx_refresh_tokens_user_active (user_id, revoked_at, expires_at)`
- `idx_refresh_tokens_user_session (user_id, session_id, revoked_at)`

Rules:

- Raw refresh tokens are never stored.
- Rotation revokes the old row, sets `replaced_by_id`, and keeps the same
  `session_id` on the new row.
- Logout revokes all active rows matching `(user_id, session_id)`.
- Reuse of a revoked token is rejected and may revoke the whole family.

### `categories`

| Column | Type | Null | Default | Notes |
|---|---|---:|---|---|
| `id` | BIGINT UNSIGNED | no | auto | PK |
| `name` | VARCHAR(100) | no | | unique |
| `slug` | VARCHAR(120) | no | | unique |
| `image_key` | VARCHAR(500) | yes | null | MinIO object key |
| `created_at` | DATETIME(3) | no | now | |
| `updated_at` | DATETIME(3) | no | now | |

Indexes:

- `uq_categories_name (name)`
- `uq_categories_slug (slug)`

### `products`

| Column | Type | Null | Default | Notes |
|---|---|---:|---|---|
| `id` | BIGINT UNSIGNED | no | auto | PK |
| `category_id` | BIGINT UNSIGNED | no | | FK categories.id, restrict delete |
| `title` | VARCHAR(200) | no | | |
| `slug` | VARCHAR(220) | no | | unique |
| `description` | TEXT | no | | |
| `price` | BIGINT | no | | IDR |
| `price_after_discount` | BIGINT | yes | null | IDR |
| `quantity` | INT UNSIGNED | no | 0 | available stock |
| `sold` | INT UNSIGNED | no | 0 | |
| `colors` | JSON | yes | null | array of strings |
| `image_cover_key` | VARCHAR(500) | yes | null | MinIO key |
| `images` | JSON | yes | null | array of up to 5 MinIO keys |
| `ratings_average` | DECIMAL(3,2) | yes | null | 0.00–5.00 |
| `ratings_quantity` | INT UNSIGNED | no | 0 | |
| `active` | TINYINT(1) | no | 1 | |
| `created_at` | DATETIME(3) | no | now | |
| `updated_at` | DATETIME(3) | no | now | |

Indexes:

- `uq_products_slug (slug)`
- `idx_products_category_active_id (category_id, active, id)` — benchmark read path
- `idx_products_price (price)`
- `idx_products_active_created_at (active, created_at)`

Rules:

- Stock changes only through checkout, cancellation, or admin adjustment.
- `quantity` must never go negative. Add a `CHECK (quantity >= 0)` if supported.
- API deletion sets `active = false`. Do not hard-delete products that appear in
  orders. Hard deletion is a maintenance operation only.

### `carts`

| Column | Type | Null | Default | Notes |
|---|---|---:|---|---|
| `id` | BIGINT UNSIGNED | no | auto | PK |
| `user_id` | BIGINT UNSIGNED | no | | FK users.id, unique |
| `created_at` | DATETIME(3) | no | now | |
| `updated_at` | DATETIME(3) | no | now | |

Indexes:

- `uq_carts_user_id (user_id)`

### `cart_items`

| Column | Type | Null | Default | Notes |
|---|---|---:|---|---|
| `id` | BIGINT UNSIGNED | no | auto | PK |
| `cart_id` | BIGINT UNSIGNED | no | | FK carts.id, cascade delete |
| `product_id` | BIGINT UNSIGNED | no | | FK products.id, restrict delete |
| `quantity` | INT UNSIGNED | no | 1 | |
| `color` | VARCHAR(50) | yes | null | |
| `created_at` | DATETIME(3) | no | now | |
| `updated_at` | DATETIME(3) | no | now | |

Indexes:

- `uq_cart_items_cart_product_color (cart_id, product_id, color)`
- `idx_cart_items_product_id (product_id)`

Note: MySQL unique indexes treat `NULL` values as distinct. For colorless
items, store an empty string `''` instead of `NULL` to enforce uniqueness.

### `coupons`

| Column | Type | Null | Default | Notes |
|---|---|---:|---|---|
| `id` | BIGINT UNSIGNED | no | auto | PK |
| `code` | VARCHAR(50) | no | | unique, uppercase |
| `type` | ENUM('percent','fixed') | no | | |
| `value` | BIGINT | no | | percent 1–100 or fixed IDR |
| `min_purchase` | BIGINT | no | 0 | |
| `max_discount` | BIGINT | yes | null | percent cap |
| `quota` | INT UNSIGNED | yes | null | total redemptions; null = unlimited |
| `per_user_limit` | INT UNSIGNED | no | 1 | |
| `starts_at` | DATETIME(3) | no | | |
| `expires_at` | DATETIME(3) | no | | |
| `active` | TINYINT(1) | no | 1 | |
| `created_by` | BIGINT UNSIGNED | yes | null | FK users.id |
| `created_at` | DATETIME(3) | no | now | |
| `updated_at` | DATETIME(3) | no | now | |

Indexes:

- `uq_coupons_code (code)`
- `idx_coupons_active_dates (active, starts_at, expires_at)`

### `coupon_redemptions`

| Column | Type | Null | Default | Notes |
|---|---|---:|---|---|
| `id` | BIGINT UNSIGNED | no | auto | PK |
| `coupon_id` | BIGINT UNSIGNED | no | | FK coupons.id |
| `user_id` | BIGINT UNSIGNED | no | | FK users.id |
| `order_id` | BIGINT UNSIGNED | no | | FK orders.id, unique |
| `discount` | BIGINT | no | | actual discount applied |
| `created_at` | DATETIME(3) | no | now | |

Indexes:

- `uq_coupon_redemptions_order_id (order_id)`
- `idx_coupon_redemptions_coupon_user (coupon_id, user_id)`

Rules:

- One redemption per order.
- Quota and per-user limit are checked inside the checkout transaction.
- Cancelling an order does not automatically restore coupon quota in v1; record
  this as a known limitation or add a compensating redemption in v1.1.

### `orders`

| Column | Type | Null | Default | Notes |
|---|---|---:|---|---|
| `id` | BIGINT UNSIGNED | no | auto | PK |
| `user_id` | BIGINT UNSIGNED | no | | FK users.id |
| `status` | ENUM(...) | no | 'pending' | see below |
| `payment_status` | ENUM(...) | no | 'pending' | see below |
| `subtotal` | BIGINT | no | | |
| `discount` | BIGINT | no | 0 | |
| `tax` | BIGINT | no | 0 | 2% of `max(0, subtotal - discount)` |
| `shipping_price` | BIGINT | no | 0 | |
| `total` | BIGINT | no | | |
| `shipping_address` | JSON | no | | snapshot |
| `coupon_id` | BIGINT UNSIGNED | yes | null | FK coupons.id |
| `idempotency_key` | VARCHAR(100) | yes | null | client key |
| `idempotency_payload_hash` | CHAR(64) | yes | null | SHA-256 of canonical request |
| `stripe_session_id` | VARCHAR(255) | yes | null | unique |
| `stripe_payment_intent_id` | VARCHAR(255) | yes | null | |
| `paid_at` | DATETIME(3) | yes | null | |
| `cancelled_at` | DATETIME(3) | yes | null | |
| `expired_at` | DATETIME(3) | yes | null | |
| `delivered_at` | DATETIME(3) | yes | null | |
| `created_at` | DATETIME(3) | no | now | |
| `updated_at` | DATETIME(3) | no | now | |

Enums:

```text
status: pending, paid, processing, shipped, delivered, cancelled, expired, refunded
payment_status: pending, paid, failed, expired, refunded
```

Indexes:

- `uq_orders_user_idempotency (user_id, idempotency_key)`
- `uq_orders_stripe_session (stripe_session_id)`
- `idx_orders_user_created (user_id, created_at)`
- `idx_orders_status_created (status, created_at)`

Rules:

- `shipping_address` is a snapshot; do not join to the user's current address.
- `idempotency_key` is unique per user. Store a SHA-256 hash of the canonical
  request payload. A duplicate with the same hash returns the existing order; a
  duplicate with a different hash returns `409 IDEMPOTENCY_CONFLICT`.
- Stock is decremented in the same transaction as the order insert.
- Cancellation of a pending order restores stock and sets `cancelled_at`.
- Expiry is handled by a cron job and sets `expired_at`.

### `order_items`

| Column | Type | Null | Default | Notes |
|---|---|---:|---|---|
| `id` | BIGINT UNSIGNED | no | auto | PK |
| `order_id` | BIGINT UNSIGNED | no | | FK orders.id, cascade delete |
| `product_id` | BIGINT UNSIGNED | yes | null | FK products.id, set null on delete |
| `product_title` | VARCHAR(200) | no | | snapshot |
| `quantity` | INT UNSIGNED | no | | |
| `color` | VARCHAR(50) | yes | null | |
| `unit_price` | BIGINT | no | | snapshot |
| `line_total` | BIGINT | no | | unit_price * quantity |
| `created_at` | DATETIME(3) | no | now | |

Indexes:

- `idx_order_items_order_id (order_id)`
- `idx_order_items_product_id (product_id)`

### `reviews`

| Column | Type | Null | Default | Notes |
|---|---|---:|---|---|
| `id` | BIGINT UNSIGNED | no | auto | PK |
| `product_id` | BIGINT UNSIGNED | no | | FK products.id, cascade delete |
| `user_id` | BIGINT UNSIGNED | no | | FK users.id, cascade delete |
| `order_item_id` | BIGINT UNSIGNED | no | | FK order_items.id, unique |
| `rating` | TINYINT UNSIGNED | no | | 1–5 |
| `comment` | TEXT | yes | null | max 2000 chars in app |
| `created_at` | DATETIME(3) | no | now | |
| `updated_at` | DATETIME(3) | no | now | |

Indexes:

- `uq_reviews_order_item_id (order_item_id)`
- `idx_reviews_product_created (product_id, created_at)`
- `idx_reviews_user_id (user_id)`

Rules:

- Review is allowed only when the related order is `delivered`.
- One review per order item.
- Product rating aggregate is recalculated synchronously in the same transaction
  on create/update/delete in v1.

### `processed_events`

| Column | Type | Null | Default | Notes |
|---|---|---:|---|---|
| `id` | BIGINT UNSIGNED | no | auto | PK |
| `event_id` | VARCHAR(255) | no | | unique, Stripe event ID |
| `type` | VARCHAR(100) | no | | |
| `processed_at` | DATETIME(3) | no | now | |

Indexes:

- `uq_processed_events_event_id (event_id)`
- `idx_processed_events_processed_at (processed_at)`

Rules:

- Insert inside the webhook transaction. Duplicate key means already processed.
- Cron prunes rows older than 30 days.

### `outbox`

| Column | Type | Null | Default | Notes |
|---|---|---:|---|---|
| `id` | BIGINT UNSIGNED | no | auto | PK |
| `topic` | VARCHAR(100) | no | | e.g. email.order_paid |
| `payload` | JSON | no | | |
| `status` | ENUM('pending','processing','sent','failed') | no | 'pending' | |
| `attempts` | INT UNSIGNED | no | 0 | |
| `available_at` | DATETIME(3) | no | now | backoff |
| `processed_at` | DATETIME(3) | yes | null | |
| `last_error` | TEXT | yes | null | |
| `created_at` | DATETIME(3) | no | now | |
| `updated_at` | DATETIME(3) | no | now | |

Indexes:

- `idx_outbox_status_available (status, available_at)`

Rules:

- Written in the same MySQL transaction as the business change (`orders` / webhook).
- Worker polls `outbox` with `FOR UPDATE SKIP LOCKED`, marks `processing`,
  enqueues the job onto the BullMQ `email` queue with `jobId = "outbox:<id>"`
  for idempotency, then marks the row `sent`.
- Retry with exponential backoff if enqueueing to Redis fails; set
  `status = failed` after 5 enqueue attempts. SMTP delivery retries, backoff,
  and the email dead-letter queue are handled by BullMQ `email`.
- Cron prunes `sent` rows older than 7 days.

## 4. Index rationale

| Query | Index |
|---|---|
| Products by category, ordered by id | `idx_products_category_active_id` |
| Products by price | `idx_products_price` |
| Product by slug | `uq_products_slug` |
| User orders by date | `idx_orders_user_created` |
| Pending orders for cron | `idx_orders_status_created` |
| Reviews by product | `idx_reviews_product_created` |
| Idempotent webhook | `uq_processed_events_event_id` |
| Outbox polling | `idx_outbox_status_available` |

Benchmark read path:

```sql
SELECT id, title, slug, price, price_after_discount, image_cover_key,
       category_id, ratings_average, ratings_quantity, quantity
FROM products
WHERE category_id = ? AND active = 1
ORDER BY id
LIMIT 20 OFFSET 0;
```

Verify with `EXPLAIN` that `idx_products_category_active_id` is used.

## 5. Seed data

### Development seed

| Entity | Count | Rules |
|---|---:|---|
| categories | 50 | IDs 1–50, deterministic names |
| products | 10,000 | IDs 1–10,000, category distributed, price 10k–5M |
| users | 1,000 | IDs 1–1,000, one admin at ID 1 |
| coupons | 5 | deterministic codes |
| reviews | optional | only for development UI testing |

Rules:

- Fixed random seed (`faker.seed(42)` or equivalent).
- Fixed IDs for categories 1–50 and products 1–100.
- Product 1–100 stock = 1,000,000 and `colors = ["black", "white"]` for
  benchmark writes.
- Generate one Argon2id hash for the seed password and reuse it for all seed
  users. Never hash 1,000 passwords one by one during seed.
- Seed is idempotent: use upserts or truncate-and-insert in a dedicated script.
- Seed must finish in under 5 minutes.

### Test seed

Small deterministic dataset:

- 3 categories.
- 20 products.
- 5 users (1 admin, 4 customers).
- 2 coupons.
- No orders unless the test creates them.

## 6. Migration rules

1. Use Drizzle Kit:
   ```bash
   bun run db:generate
   bun run db:migrate
   ```
2. Inspect generated SQL before applying.
3. Commit schema changes and the generated migration in the same PR.
4. Never edit an applied migration.
5. Use expand/contract for breaking changes:
   - Add new column/table.
   - Deploy code that writes both.
   - Backfill.
   - Remove old column/table later.
6. Do not drop a column or table in the same release that stops using it.
7. Every migration must work on a fresh database and on a database with seed
   data.
8. CI checks that no migration is missing.
9. Production migrations run after a backup and before the new app starts.
10. Destructive migrations require an explicit ADR and a restore plan.

## 7. Retention and cleanup

| Data | Retention | Mechanism |
|---|---|---|
| Orders and order items | Forever | No deletion |
| Reviews | Forever | Deleted only on user/product deletion policy |
| Refresh tokens | 30 days after expiry | Cron |
| Processed events | 30 days | Cron |
| Outbox sent rows | 7 days | Cron |
| Application logs | Provider retention | Do not store in MySQL |
| Backups | 7 days local + provider policy | Host cron |

## 8. Data privacy

- Never log passwords, tokens, full addresses, or Stripe payloads.
- Redact `authorization`, `cookie`, `password`, `token`, and `secret` fields.
- Store only the minimum PII needed for orders.
- Do not expose user emails in public product/review responses.
- A future admin user list (v1.1) may include email, but only for authenticated
  admins.
- If a secret is committed, rotate it immediately. Removing the commit is not
  enough.
