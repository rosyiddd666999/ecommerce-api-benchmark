# E-Commerce API & Multi-Runtime Benchmark (`ecommerce-api-benchmark`)

[![CI](https://github.com/rosyiddd666999/ecommerce-api-benchmark/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/rosyiddd666999/ecommerce-api-benchmark/actions/workflows/ci.yml)
[![CodeQL](https://github.com/rosyiddd666999/ecommerce-api-benchmark/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/rosyiddd666999/ecommerce-api-benchmark/actions/workflows/codeql.yml)
[![Security](https://github.com/rosyiddd666999/ecommerce-api-benchmark/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/rosyiddd666999/ecommerce-api-benchmark/actions/workflows/security.yml)

Production-grade **e-commerce REST API & background worker** built with **Bun, ElysiaJS, TypeScript, Drizzle ORM, MySQL 8.4, Redis 7, BullMQ, MinIO, Stripe, Prometheus, and Grafana**, paired with a reproducible **multi-runtime benchmark framework** (`ElysiaJS` vs `FastAPI` vs `Rust/Axum`).

---

## Project Status

The core production platform (`M0`–`M5`) is **implemented, tested against real MySQL/Redis/MinIO services, and merged on `main`**.

| Milestone | Scope | Status |
| --- | --- | --- |
| **M0 — Contract & Reset** | API contract, ERD, benchmark protocol, ADRs, Bun spike verification | Completed |
| **M1 — Infra & Schema** | Bun workspace, Docker Compose (`core`/`obs`/`bench`), 13-table Drizzle schema, deterministic seed, `/health`, `/ready` | Completed |
| **M2 — Auth & Platform** | Argon2id auth, JWT + rotating SHA-256 refresh tokens with reuse detection, RBAC, tiered Redis Lua rate limits, OpenAPI, Eden client | Completed |
| **M3 — Catalog & Media** | Category/Product CRUD, indexed filters & sorting, O(1) versioned Redis cache-aside, presigned MinIO `PUT` uploads + MIME/size validation | Completed |
| **M4 — Commerce Core** | Cart API, coupons, `SELECT ... FOR UPDATE` atomic checkout, Stripe Checkout + mock adapter, `Idempotency-Key` hashing, webhook dedup, order transitions, outbox rows, reviews | Completed |
| **M5 — Async & Observability** | BullMQ `email` & `maintenance` queues, `FOR UPDATE SKIP LOCKED` outbox relay, Nodemailer emails, cron order expiry & pruning, Prometheus `/metrics`, Grafana dashboard, `SIGTERM` graceful shutdown | Completed |
| **M6 — Tests & CI** | Service-layer 80% LCOV coverage gate, OpenAPI/benchmark contract suite, randomized flaky audit | Completed |
| **M7 — Benchmark** | Raw comparators (`ElysiaJS`, `FastAPI`, `Axum`), Track A & Track B k6 workloads, raw artifacts | Planned |
| **M8 — Docs & Deploy** | Production VPS setup (`Caddy` + Compose + GHCR + rollback scripts) and release notes | Planned |

---

## Architecture

```mermaid
flowchart LR
  Client["Client / Storefront"] --> Edge["Caddy Reverse Proxy\n(TLS + blocks public /metrics)"]
  Edge --> API["API Server\n(Bun + ElysiaJS)"]

  API -->|"Drizzle ORM\n(FOR UPDATE locks)"| MySQL["MySQL 8.4\n(13 tables + transactional outbox)"]
  API -->|"Rate limit + cache-aside\n(O(1) versioned keys)"| Redis["Redis 7"]
  API -->|"Presigned PUT + verify"| MinIO["MinIO (S3-compatible)"]
  API -->|"Checkout session + webhooks"| Stripe["Stripe / Mock Gateway"]

  MySQL -->|"SELECT ... FOR UPDATE\nSKIP LOCKED"| Worker["BullMQ Worker\n(start:worker)"]
  Redis <-->|"email & maintenance queues"| Worker
  Worker -->|"Nodemailer SMTP"| Mail["SMTP / Mailpit (local)"]

  Prom["Prometheus"] -->|"GET /metrics (15s)"| API
  Grafana["Grafana\n(API Overview Dashboard)"] --> Prom
```

### Key Engineering Capabilities (Live on `main`)
- **Authentication & Security:** Argon2id password hashing, JWT access tokens + rotating SHA-256 refresh token families (`replaced_by_id` reuse detection revokes compromised sessions), customer/admin RBAC, CORS allowlist, security headers (`nosniff`, `DENY`), tiered Redis Lua rate limiter, and Pino log redaction.
- **Catalog, Cache & Media:** Versioned O(1) Redis cache-aside (`catalog:v`, `catalog:products:list:v`) without `KEYS *`, indexed pagination/filtering (`idx_products_category_active_id`), presigned MinIO uploads with byte-size & magic/header verification.
- **Atomic Checkout & Payments:** Sorted-product-ID `SELECT ... FOR UPDATE` stock reservation (zero oversell under concurrency), idempotent checkout (`Idempotency-Key` + canonical SHA-256 request hash returning `409 IDEMPOTENCY_CONFLICT` on mismatch), compensating stock/order cancellation if payment initialization fails, and Stripe webhook verification (`processed_events` deduplication + raw UTF-8 body signature check).
- **Async Worker & Observability:** Outbox poller using `FOR UPDATE SKIP LOCKED` with exponential backoff, BullMQ DLQ retention (`removeOnFail: false`), idempotent scheduled cron jobs (`expire-pending-orders` >24h with stock restore, `prune-and-expire` for expired coupons + 30d/7d retention), Prometheus exposition (`GET /metrics`), provisioned Grafana dashboard, and timeout-bounded single-flight `SIGTERM` shutdown across API and worker.

---

## Stack & Repository Layout

| Layer | Technology |
| --- | --- |
| Runtime & Package Manager | Bun `1.3.14` ([`.bun-version`](.bun-version)) |
| Web Framework & Type-Safe Client | ElysiaJS `1.4` + TypeScript strict mode + Eden Treaty |
| Database & Migrations | MySQL `8.4` + Drizzle ORM + `drizzle-kit` |
| Cache & Queues | Redis `7` (`ioredis`) + BullMQ `6.7` |
| Object Storage & Email | MinIO (`Bun.S3Client`) + Nodemailer (Mailpit in local dev) |
| Payments | Stripe SDK `23` + deterministic `MockPaymentProvider` |
| Observability | Pino JSON logs + `prom-client` `/metrics` + Prometheus + Grafana |
| Linting & CI/CD | Biome + TypeScript + GitHub Actions + CodeQL + Trivy + Bun audit |

```text
ecommerce-api-benchmark/
├── apps/
│   └── api-elysia/
│       ├── drizzle/                  # SQL migrations & Drizzle snapshots
│       ├── src/
│       │   ├── async/                # BullMQ queues, worker runtime, outbox relay, email & crons
│       │   ├── auth/                 # Argon2id, JWT, rotating refresh tokens, RBAC guards
│       │   ├── cache/                # Versioned Redis & memory product cache-aside
│       │   ├── catalog/              # Category & product repositories + slug utilities
│       │   ├── commerce/             # Cart, coupons, checkout, stock locks, Stripe, outbox, reviews
│       │   ├── config/               # Fail-fast env loader & secret redaction
│       │   ├── db/                   # Pool, schema (13 tables), migrate, deterministic seeds
│       │   ├── health/               # /health & /ready (MySQL, Redis, MinIO probes)
│       │   ├── lifecycle/            # Single-flight timeout-bounded shutdown coordinator
│       │   ├── media/                # S3 presign/verify/delete adapter + URL builder
│       │   ├── metrics/              # MetricsRegistry (HTTP, cache, pool, dependency, BullMQ)
│       │   ├── plugins/              # Security, request-logger, error-handler, metrics, OpenAPI
│       │   ├── rate-limit/           # Tiered Redis Lua & memory limiters
│       │   ├── routes/               # /api/v1 HTTP endpoints
│       │   ├── index.ts              # HTTP API entrypoint
│       │   └── worker.ts             # Dedicated BullMQ + outbox worker entrypoint
│       └── test/
│           ├── unit/                 # Fast offline unit & contract tests (44 files)
│           └── integration/          # Real MySQL/Redis/MinIO/SMTP/SIGTERM tests (34 files)
├── infra/
│   ├── Caddyfile                     # Reverse proxy (blocks public /metrics with 404)
│   ├── docker-compose.prod.yml       # Production stack (api, worker, db, redis, minio, caddy, obs)
│   ├── prometheus/prometheus.yml     # Scrapes api:3000/metrics every 15s
│   ├── grafana/provisioning/         # Prometheus datasource + API Overview dashboard JSON
│   ├── mysql/init/                   # Creates ecommerce_test DB locally
│   └── scripts/                      # Deploy, rollback, and backup scripts
├── docs/                             # Engineering handbook (workflow, contract, ERD, benchmark, runbook)
├── docker-compose.yml                # Local Compose stack (core, obs, bench profiles)
└── .github/workflows/                # CI, Deploy (gated by DEPLOY_ENABLED), CodeQL, Security, Release
```

*(Note: `benchmarks/` comparators and k6 scripts are scheduled for **M7** — see [`docs/09-BENCHMARK.md`](docs/09-BENCHMARK.md).)*

---

## API Endpoints Summary

Full OpenAPI 3 specification and interactive docs are served at `GET /openapi.json` and `GET /docs`.

| Area | Endpoints | Notes |
| --- | --- | --- |
| **System** | `GET /health`, `GET /ready`, `GET /metrics`, `GET /api/v1` | `/metrics` requires `METRICS_ENABLED=true` (blocked externally by Caddy) |
| **Auth & Users** | `POST /api/v1/auth/{register,login,refresh,logout}`, `GET /api/v1/auth/me`, `PATCH /api/v1/users/me` | Cookie/body refresh rotation, session revocation on logout & reuse |
| **Catalog & Media** | `GET/POST/PATCH/DELETE /api/v1/categories`, `GET/POST/PATCH/DELETE /api/v1/products`, `POST /api/v1/products/:id/images/{presign,confirm}`, `DELETE /api/v1/products/:id/images` | Admin writes invalidate product/catalog Redis cache versions atomically |
| **Cart & Coupons** | `GET /api/v1/cart`, `POST /api/v1/cart/items`, `PATCH/DELETE /api/v1/cart/items/:id`, `GET/POST/PATCH/DELETE /api/v1/coupons`, `POST /api/v1/coupons/validate` | Enforces stock/color, active dates, min purchase, quota, per-user limit |
| **Orders & Webhooks** | `GET/POST /api/v1/orders`, `GET /api/v1/orders/:id`, `POST /api/v1/orders/:id/{cancel,status}`, `POST /api/v1/webhooks/stripe` | Atomic checkout (`Idempotency-Key`), payment failure restock compensation |
| **Reviews** | `GET/POST /api/v1/products/:id/reviews`, `PATCH/DELETE /api/v1/reviews/:id` | Verified-purchase delivered orders only; updates product ratings atomically |

---

## Quick Start (Local Development)

### Prerequisites
- **Bun** `1.3.14` (pinned in [`.bun-version`](.bun-version))
- **Docker Engine** `24+` & **Docker Compose** `v2.20+`

### Run Infrastructure, API, and Worker
```bash
git clone https://github.com/rosyiddd666999/ecommerce-api-benchmark.git
cd ecommerce-api-benchmark

cp .env.example .env
bun install

# Start MySQL 8.4, Redis 7, MinIO, and Mailpit
docker compose --profile core up -d

# Apply schema migrations & deterministic seed
bun run db:migrate
bun run db:seed

# Start HTTP API (watch mode) & dedicated BullMQ worker in separate terminals
bun run dev
bun run --cwd apps/api-elysia start:worker
```

Local service endpoints:
- **API & Swagger UI:** `http://localhost:3000` (`/docs`, `/openapi.json`, `/health`, `/ready`)
- **Mailpit SMTP / UI:** `127.0.0.1:1025` / `http://localhost:8025`
- **MinIO Console:** `http://localhost:9001` (`minioadmin` / `minioadmin`)
- **Prometheus & Grafana (optional observability profile):** run `docker compose --profile core --profile obs up -d` -> Prometheus `http://localhost:9090`, Grafana `http://localhost:3001` (`admin` / `admin`)

> [!TIP]
> If host port `6379` is already occupied on your machine, start Compose and run commands with an alternate Redis port, e.g. `REDIS_PORT=6380 docker compose --profile core up -d` and `REDIS_URL="redis://127.0.0.1:6380"`.

---

## Testing & Verification

Tests are split into two layers so fast feedback works offline while critical database, cache, storage, queue, and signal behaviors are proven against real services:

1. **Unit Suite (`bun run test:unit`):** Uses in-memory repositories/stores (`MemoryCacheStore`, `MemoryRateLimitStore`, etc.) and synthetic payloads. Requires **no Docker services or `.env`**.
2. **Integration Suite (`bun run test:integration`):** Exercises real **MySQL 8.4**, **Redis 7**, **MinIO**, an in-process TCP **SMTP sink**, and live **API/Worker subprocess `SIGTERM`** shutdowns.
   - Protected by [`assertSafeTestDatabaseUrl`](apps/api-elysia/test/integration/helpers/env.ts), refusing to run against non-test databases (`ecommerce_test`, `app_test`, or `*_test` only).
   - Defaults to `mysql://app:app@127.0.0.1:3306/ecommerce_test` and `redis://127.0.0.1:6379` unless `TEST_DATABASE_URL` / `REDIS_URL` are provided.

### Run Checks Locally
```bash
bun run lint
bun run typecheck
bun run test:unit

# With local Docker core profile running & ecommerce_test migrated:
TEST_DATABASE_URL="mysql://app:app@127.0.0.1:3306/ecommerce_test" \
REDIS_URL="redis://127.0.0.1:6379" \
bun run test:integration

# Full merged service-layer LCOV coverage check (>= 80% threshold):
TEST_DATABASE_URL="mysql://app:app@127.0.0.1:3306/ecommerce_test" \
REDIS_URL="redis://127.0.0.1:6379" \
bun run test:coverage
```

### Latest Verified Results (`M6` Complete)

| Check | Command | Observed Result |
| --- | --- | --- |
| Formatter & Linter | `bun run lint` (`biome check .`) | **159 files checked, 0 warnings/errors** |
| Type Checking | `bun run typecheck` (`tsc --noEmit`) | **0 errors** |
| Unit & Contract Tests | `bun run test:unit` (incl. `--randomize` 3x) | **102 pass, 0 fail** (`1,305` assertions across `44` files) |
| Integration Tests | `bun run test:integration` (incl. `--randomize` 2x) | **38 pass, 0 fail** (`365` assertions across `34` files) |
| Service-Layer Coverage Gate | `bun run test:coverage` (`unit + integration` LCOV) | **86.11% line coverage** (`5,845 / 6,788` lines across `31` files; threshold: `80.00%`) |
| GitHub Actions (`ci.yml`) | Pull Request & `main` CI | **All required checks green (`< 2m`)**: `CI required`, `Service coverage gate`, `Unit tests`, `Integration tests`, `Lint & typecheck` + Drizzle drift guard, `Docker build`, `CodeQL`, `Trivy`, `Bun audit` |

#### Service-Layer Coverage Visualization

> Generated from merged `unit + integration` LCOV (`apps/api-elysia/coverage/merged/lcov.info`). GitHub Actions also publishes interactive per-run charts to the **Workflow Summary** tab (`$GITHUB_STEP_SUMMARY`) and uploads a full browsable HTML report (`service-coverage-html` artifact via `genhtml`). For local HTML inspection after `bun run test:coverage`, run `(cd apps/api-elysia && genhtml coverage/merged/lcov.info -o coverage/html)`.

![Service-Layer LCOV Coverage](docs/assets/service-coverage.svg)

```mermaid
xychart-beta horizontal
    title "Service-Layer LCOV Line Coverage by Domain (%)"
    x-axis ["lifecycle", "rate-limit", "metrics", "cache", "async", "media", "users", "catalog", "commerce", "auth"]
    y-axis "Coverage (%)" 0 --> 100
    bar [97.89, 97.12, 95.21, 95.08, 90.53, 89.51, 88.83, 86.35, 83.61, 82.34]
    line [80, 80, 80, 80, 80, 80, 80, 80, 80, 80]
```

<details>
<summary>Detailed LCOV Breakdown — 10 Service Domains &amp; 31 Source Files (5,845 / 6,788 lines = 86.11%)</summary>

##### Per-Domain Summary

| Domain | Files | Covered Lines | Total Lines | Coverage |
| --- | ---: | ---: | ---: | ---: |
| `src/lifecycle/` | 1 | 93 | 95 | **97.89%** |
| `src/rate-limit/` | 1 | 101 | 104 | **97.12%** |
| `src/metrics/` | 1 | 159 | 167 | **95.21%** |
| `src/cache/` | 1 | 174 | 183 | **95.08%** |
| `src/async/` | 5 | 813 | 898 | **90.53%** |
| `src/media/` | 2 | 128 | 143 | **89.51%** |
| `src/users/` | 1 | 167 | 188 | **88.83%** |
| `src/catalog/` | 3 | 905 | 1,048 | **86.35%** |
| `src/commerce/` | 10 | 2,806 | 3,356 | **83.61%** |
| `src/auth/` | 6 | 499 | 606 | **82.34%** |
| **Total** | **31** | **5,845** | **6,788** | **86.11%** |

##### Per-File LCOV Breakdown (sorted ascending by coverage %)

| File | Covered | Total | Coverage |
| --- | ---: | ---: | ---: |
| `src/commerce/review-repository.ts` | 315 | 455 | 69.23% |
| `src/commerce/coupon-repository.ts` | 410 | 536 | 76.49% |
| `src/auth/guards.ts` | 83 | 106 | 78.30% |
| `src/auth/token-service.ts` | 281 | 355 | 79.15% |
| `src/commerce/cart-repository.ts` | 346 | 428 | 80.84% |
| `src/catalog/category-repository.ts` | 207 | 254 | 81.50% |
| `src/async/outbox-relay.ts` | 149 | 177 | 84.18% |
| `src/commerce/payment-gateway.ts` | 103 | 122 | 84.43% |
| `src/auth/password.ts` | 28 | 33 | 84.85% |
| `src/commerce/order-repository.ts` | 1,067 | 1,226 | 87.03% |
| `src/catalog/product-repository.ts` | 671 | 765 | 87.71% |
| `src/async/maintenance-jobs.ts` | 179 | 204 | 87.75% |
| `src/media/storage.ts` | 118 | 133 | 88.72% |
| `src/users/repository.ts` | 167 | 188 | 88.83% |
| `src/async/email-sender.ts` | 177 | 192 | 92.19% |
| `src/async/worker-runtime.ts` | 197 | 213 | 92.49% |
| `src/catalog/slug.ts` | 27 | 29 | 93.10% |
| `src/commerce/webhook-processor.ts` | 383 | 407 | 94.10% |
| `src/auth/cookies.ts` | 34 | 36 | 94.44% |
| `src/auth/jwt.ts` | 53 | 56 | 94.64% |
| `src/cache/product-cache.ts` | 174 | 183 | 95.08% |
| `src/metrics/registry.ts` | 159 | 167 | 95.21% |
| `src/rate-limit/limiter.ts` | 101 | 104 | 97.12% |
| `src/lifecycle/shutdown.ts` | 93 | 95 | 97.89% |
| `src/async/queues.ts` | 111 | 112 | 99.11% |
| `src/auth/duration.ts` | 20 | 20 | 100.00% |
| `src/commerce/idempotency.ts` | 42 | 42 | 100.00% |
| `src/commerce/order-stock.ts` | 45 | 45 | 100.00% |
| `src/commerce/outbox.ts` | 28 | 28 | 100.00% |
| `src/commerce/stripe-webhook.ts` | 67 | 67 | 100.00% |
| `src/media/url.ts` | 10 | 10 | 100.00% |

</details>

---

## Important Security & Operational Notes

- **Production Config Fail-Fast:** [`loadConfig`](apps/api-elysia/src/config/env.ts) validates all required env vars at boot, rejects weak JWT secrets or `BENCHMARK_MODE=true` when `NODE_ENV=production`, and never logs secret values (`redactConfig`).
- **Metrics Endpoint Protection:** Prometheus metrics at `GET /metrics` are gated by `METRICS_ENABLED` (`404` when false) and blocked from public internet traffic by [`infra/Caddyfile`](infra/Caddyfile) (`respond @metrics 404`).
- **Benchmark Fairness Rules:** Benchmark apps under `benchmarks/` (M7) follow [`docs/09-BENCHMARK.md`](docs/09-BENCHMARK.md); the `X-Benchmark-User` header is never honored by the production `apps/api-elysia` app when `BENCHMARK_MODE=false`.
- **CI Branch Protection:** GitHub ruleset enforces `CI required` as the single required check on `main`; VPS deployment in [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) is safely gated behind repository variable `DEPLOY_ENABLED=true`.
- **Legacy Archive:** The prior Express 5 + Sequelize codebase is preserved under git tag `archive/express-v1` and is excluded from `main`.

---

## Engineering Handbook

Full operational documentation lives under [`docs/`](docs/README.md):

| Document | Topic |
| --- | --- |
| [`docs/01-WORKFLOW.md`](docs/01-WORKFLOW.md) | Branch naming, Conventional Commits, PRs, releases, hotfixes |
| [`docs/02-ISSUES.md`](docs/02-ISSUES.md) | Milestones, labels, issue templates, DoR/DoD |
| [`docs/03-LOCAL-DEV.md`](docs/03-LOCAL-DEV.md) | Local Docker setup, ports, migrations, seeds, troubleshooting |
| [`docs/04-CI-CD.md`](docs/04-CI-CD.md) | GitHub Actions pipeline, GHCR, VPS deploy, rollback |
| [`docs/05-ROADMAP.md`](docs/05-ROADMAP.md) | M0–M8 implementation roadmap & exit criteria |
| [`docs/06-JUNIOR-PLAYBOOK.md`](docs/06-JUNIOR-PLAYBOOK.md) | Step-by-step execution loop |
| [`docs/07-API-CONTRACT.md`](docs/07-API-CONTRACT.md) | Endpoint contracts, pagination, error envelopes |
| [`docs/08-DATA-MODEL.md`](docs/08-DATA-MODEL.md) | MySQL schema, indexes, enums, seeding rules |
| [`docs/09-BENCHMARK.md`](docs/09-BENCHMARK.md) | Track A / Track B multi-runtime benchmark protocol |
| [`docs/10-RUNBOOK.md`](docs/10-RUNBOOK.md) | VPS provisioning, backups, restore, incident playbooks |
| [`docs/11-DECISIONS.md`](docs/11-DECISIONS.md) | Architecture Decision Records (`docs/adr/`) |

## Contributing & Security

- Read [`CONTRIBUTING.md`](CONTRIBUTING.md) before opening a PR (`CI required` must pass).
- Do not open public issues for security vulnerabilities; report privately per [`SECURITY.md`](SECURITY.md).
