# 05 — Execution Roadmap (M0–M8)

This roadmap turns the PRD into executable milestones. It assumes:

- Solo developer.
- 10–20 focused hours per week.
- Target: portfolio-ready v1 in 18–24 weeks.
- Full PRD scope (OTel, image processing, admin user CRUD, forgot/reset) moves
  to v1.1 if time is tight.

## 1. v1 scope

### In scope

- Bun + TypeScript + ElysiaJS API.
- MySQL 8 + Drizzle ORM.
- Redis 7 for cache, rate limit, and queues.
- MinIO with presigned PUT upload.
- Stripe Checkout + webhook idempotency + MockPaymentProvider.
- Auth: register, login, refresh, logout, JWT rotation, RBAC.
- Products, categories, cart, coupons, orders, reviews, users.
- Pino structured logs and Prometheus metrics.
- BullMQ email queue and two cron jobs.
- Unit, integration, and contract tests.
- CI/CD with GitHub Actions, GHCR, VPS deployment.
- Benchmark Track A (raw) and Track B (production overhead).
- README, runbook, and Medium article draft.

### Deferred to v1.1

- OpenTelemetry tracing and Tempo.
- Image resize/WebP variants and orphan cleanup.
- Admin user CRUD and forgot/reset password.
- Advanced Grafana dashboards and alerting.
- Multi-region, Kubernetes, staging environment.

### Explicit non-goals

- Real production Stripe live keys.
- Real transactional email provider.
- Admin frontend.
- Mobile app.
- Search engine.
- Multi-currency.
- PCI compliance scope beyond Stripe Checkout.

## 2. Milestone overview

| Milestone | Weeks | Hours (ideal) | Depends on | Exit gate |
|---|---:|---:|---|---|
| M0 Contract & reset | 1–2 | 30 | none | Contract, ERD, benchmark protocol, ADRs approved; repo reset |
| M1 Infra & schema | 3–4 | 30 | M0 | Compose core healthy; seed 10k/1k/50; indexes verified |
| M2 Auth & platform | 5–7 | 45 | M1 | Auth tests, 429, revocation, OpenAPI |
| M3 Catalog & media | 8–10 | 45 | M2 | Cache hit/miss, invalidation, presigned upload E2E |
| M4 Commerce core | 11–14 | 60 | M3 | No oversell under parallel checkout; idempotent webhook |
| M5 Async & observability | 15–16 | 30 | M4 | Email queue, cron, metrics, basic dashboard |
| M6 Test & CI | 17–18 | 30 | M5 | CI green, coverage ≥ 80% service layer |
| M7 Benchmark | 19–22 | 60 | M1, M4 | Track A + B results, fairness checklist |
| M8 Docs & deploy | 23–24 | 30 | M6, M7 | Public demo, runbook, article draft, backup verified |

Hours are ideal focused hours, not calendar hours. Add 20% buffer.

## 3. M0 — Contract and repository reset (weeks 1–2)

### Goal

Remove ambiguity before writing code. Freeze the API contract, data model,
benchmark protocol, and repository workflow.

### Tasks

| ID | Task | Output |
|---|---|---|
| M0-01 | Tag and archive legacy Express code | `archive/express-v1` tag; legacy code removed from `main` |
| M0-02 | Create monorepo skeleton | `apps/`, `benchmarks/`, `infra/`, `docs/`, `scripts/` |
| M0-03 | Freeze API contract | `docs/07-API-CONTRACT.md` reviewed |
| M0-04 | Freeze data model | `docs/08-DATA-MODEL.md` with ERD |
| M0-05 | Freeze benchmark protocol | `docs/09-BENCHMARK.md` reviewed |
| M0-06 | Write ADRs | ADR-0001 to ADR-0010 |
| M0-07 | Configure GitHub workflow | Branch ruleset, labels, milestones, project board |
| M0-08 | Create CI skeleton | `ci.yml` with preflight/lint/typecheck placeholders |
| M0-09 | Create deploy skeleton | `deploy.yml` with guard/build, deployment disabled |
| M0-10 | POC compatibility spikes | Bun S3 presign, BullMQ on Bun, prom-client, Stripe raw webhook |

### Exit criteria

- [ ] `archive/express-v1` tag exists.
- [ ] API contract lists every endpoint, request, response, and error code.
- [ ] Data model lists every table, column, index, enum, and constraint.
- [ ] Benchmark protocol lists endpoints, load stages, dataset, metrics, artifacts.
- [ ] ADRs record repo, auth, payment, benchmark, deployment, media, branching, schema, and image-tag decisions.
- [ ] GitHub project has M0–M8 milestones and labels.
- [ ] `CI required` check exists and passes on a docs-only PR.
- [ ] POC results are documented in the relevant issue.

### Common mistakes

- Starting code before the contract is frozen.
- Keeping the Express code in the same root and mixing dependencies.
- Creating a long-lived `develop` branch.
- Skipping MinIO compatibility verification until M3.

## 4. M1 — Infrastructure and schema (weeks 3–4)

### Goal

A reproducible local environment with the canonical database schema and seed
data.

### Tasks

| ID | Task | Output |
|---|---|---|
| M1-01 | Bun workspace root | `package.json`, `bun.lock`, `.bun-version`, scripts |
| M1-02 | Local Docker Compose | `docker-compose.yml` with `core`, `obs`, `bench` profiles |
| M1-03 | Drizzle schema and migration | `apps/api-elysia/src/db/schema/`, `drizzle/` |
| M1-04 | Seed script | 50 categories, 10k products, 1k users, deterministic IDs |
| M1-05 | Health and readiness | `/health`, `/ready` with dependency checks |
| M1-06 | Config loader | Validated environment configuration |
| M1-07 | CI integration wiring | MySQL/Redis/MinIO services in `ci.yml` |
| M1-08 | Migration drift check | `db:generate` + `git diff --exit-code` in CI |

### Exit criteria

- [ ] `docker compose --profile core up -d` is healthy in under 90 seconds.
- [ ] `bun run db:migrate` applies cleanly on a fresh database.
- [ ] `bun run db:seed` is idempotent and finishes in under 5 minutes.
- [ ] `EXPLAIN` confirms the product list query uses the intended index.
- [ ] `/health` returns 200; `/ready` returns 200 only when all dependencies work.
- [ ] CI integration job passes on `main`.

### Common mistakes

- Seeding 1,000 users with bcrypt cost 12; it takes too long. Use a precomputed
  hash or low cost for seed data.
- Using `sequelize.sync()` style auto-migration. Use generated, committed
  migrations.
- Forgetting the MinIO bucket creation step.
- Using the development database for integration tests.

## 5. M2 — Auth and platform (weeks 5–7)

### Goal

A production-grade request pipeline and complete authentication.

### Tasks

| ID | Task | Output |
|---|---|---|
| M2-01 | Elysia app factory | `src/app.ts`, plugin registration |
| M2-02 | Error envelope | Consistent `{ error: { code, message, request_id, details } }` |
| M2-03 | Request ID and Pino | Structured logs with redaction |
| M2-04 | Redis rate limiter | Tiers: auth 10/min/IP, orders 30/min/user, products 120/min/IP |
| M2-05 | JWT access/refresh | Rotation, revocation, hashed refresh token storage |
| M2-06 | RBAC | `customer` and `admin` guards |
| M2-07 | Auth routes | register, login, refresh, logout, me |
| M2-08 | OpenAPI | `@elysiajs/openapi` with schemas |
| M2-09 | Eden Treaty client | Type-safe test client |
| M2-10 | Auth tests | Unit + integration |

### Exit criteria

- [ ] 11th auth request in a minute returns 429 with `X-RateLimit-*` headers.
- [ ] Revoked refresh token returns 401.
- [ ] Expired access token returns 401 with a stable error code.
- [ ] Password hash is never returned or logged.
- [ ] OpenAPI covers every implemented route.
- [ ] `bun run typecheck` and auth tests pass in CI.

## 6. M3 — Catalog and media (weeks 8–10)

### Goal

Products, categories, caching, and direct-to-MinIO uploads.

### Tasks

| ID | Task | Output |
|---|---|---|
| M3-01 | Category CRUD | Admin-only writes, public reads |
| M3-02 | Product CRUD | Pagination, filter by category/price, sort |
| M3-03 | Redis cache-aside | Cache product list and detail |
| M3-04 | Cache invalidation | Invalidate on product/category writes |
| M3-05 | Presigned PUT | `Bun.S3Client` presign, object key storage |
| M3-06 | Upload confirmation | Verify object exists and content type |
| M3-07 | Catalog tests | Cache hit/miss, invalidation, upload E2E |

### Exit criteria

- [ ] Listing 20 products from 10,000 rows uses the index.
- [ ] Second identical list request is a cache hit.
- [ ] Product update invalidates the affected cache keys.
- [ ] Presigned URL uploads a real file to MinIO.
- [ ] Invalid content type or oversized upload is rejected.

## 7. M4 — Commerce core (weeks 11–14)

### Goal

Cart, checkout, stock safety, Stripe, and idempotent webhooks.

### Tasks

| ID | Task | Output |
|---|---|---|
| M4-01 | Cart API | Add, update, remove, clear, availability check |
| M4-02 | Coupon validation | Active, date, quota, per-user limit, minimum purchase |
| M4-03 | Checkout transaction | `SELECT ... FOR UPDATE`, stock decrement, order insert |
| M4-04 | Payment adapter | `PaymentGateway` interface, `StripeProvider`, `MockPaymentProvider` |
| M4-05 | Idempotency key | Duplicate checkout returns the same order |
| M4-06 | Stripe webhook | Raw body signature verification |
| M4-07 | Processed events | Unique `event_id`, exactly-once effect |
| M4-08 | Outbox | Email event row written in the same DB transaction |
| M4-09 | Order status machine | Allowed transitions and cancellation restock |
| M4-10 | Commerce tests | Concurrency, idempotency, webhook replay |

### Exit criteria

- [ ] 100 parallel checkouts never oversell.
- [ ] A failed checkout rolls back stock and order rows.
- [ ] Duplicate `Stripe-Signature` event produces one effect.
- [ ] Duplicate `Idempotency-Key` returns the same order.
- [ ] Pending orders older than 24 hours are cancelled and stock restored.
- [ ] Stripe test webhook works through the Stripe CLI.

## 8. M5 — Async and observability (weeks 15–16)

### Goal

Background work and basic production visibility.

### Tasks

| ID | Task | Output |
|---|---|---|
| M5-01 | BullMQ queues | `email` (fed by outbox relay), `maintenance` |
| M5-02 | Worker process | Separate `bun run start:worker` process/container |
| M5-03 | Outbox relay & email | Poll `outbox`, enqueue to BullMQ `email`, send via Nodemailer/Mailpit |
| M5-04 | Cron 1 | Cancel pending orders older than 24 hours |
| M5-05 | Cron 2 | Expire coupons and prune processed events |
| M5-06 | Prometheus metrics | HTTP, DB pool, Redis, cache, queue metrics |
| M5-07 | Grafana dashboard | Request rate, latency, errors, queue depth |
| M5-08 | Graceful shutdown | Close server, DB, Redis, queues |

### Exit criteria

- [ ] A failed email job retries with backoff and lands in the DLQ.
- [ ] Cron jobs are idempotent and registered once.
- [ ] `/metrics` exposes the documented metric names.
- [ ] Dashboard shows live traffic.
- [ ] SIGTERM closes connections cleanly.

## 9. M6 — Tests and CI (weeks 17–18)

### Goal

A reliable test suite and CI that a junior can trust.

### Tasks

| ID | Task | Output |
|---|---|---|
| M6-01 | Unit test suite | Discount, stock, coupon, idempotency, auth |
| M6-02 | Integration suite | MySQL, Redis, MinIO |
| M6-03 | Contract tests | OpenAPI and benchmark response schemas |
| M6-04 | Coverage threshold | 80% service layer |
| M6-05 | CI performance | Under 10 minutes with caching |
| M6-06 | Flaky test audit | No order-dependent tests |

### Exit criteria

- [ ] CI is green and under 10 minutes.
- [ ] Coverage threshold is enforced.
- [ ] Integration tests run against real services.
- [ ] No test depends on local wall-clock time or execution order.
- [ ] `CI required` is the only required check.

## 10. M7 — Benchmark (weeks 19–22)

### Goal

A fair, reproducible benchmark of Elysia, FastAPI, and Axum.

### Tasks

| ID | Task | Output |
|---|---|---|
| M7-01 | Shared schema and fixtures | `benchmarks/shared/` |
| M7-02 | FastAPI app | 3 endpoints, SQLAlchemy Async |
| M7-03 | Axum app | 3 endpoints, SQLx |
| M7-04 | k6 scripts | health, products cached, products uncached, orders |
| M7-05 | Runner | Reset DB/Redis, warmup, 3 runs |
| M7-06 | Track A | Raw fair comparison |
| M7-07 | Track B | Elysia raw vs Elysia production |
| M7-08 | Results | JSON, CSV, charts, summary |
| M7-09 | Fairness checklist | Signed methodology |

### Exit criteria

- [ ] All three apps pass shared contract tests.
- [ ] 3 measured runs per scenario.
- [ ] Error rate under 1%; no timeouts.
- [ ] Run-to-run variance under 10%.
- [ ] Results include CPU, RAM, image size, build time, and LoC.
- [ ] Article claims are traceable to artifacts.

## 11. M8 — Docs and deploy (weeks 23–24)

### Goal

A public, reproducible portfolio project.

### Tasks

| ID | Task | Output |
|---|---|---|
| M8-01 | README rewrite | Architecture, quick start, benchmark table |
| M8-02 | VPS setup | Docker, Caddy, deploy user, firewall |
| M8-03 | Production secrets | `.env.production`, chmod 600 |
| M8-04 | First deploy | GHCR image, health check, rollback test |
| M8-05 | Backups | MySQL dump + MinIO mirror, restore test |
| M8-06 | Runbook | Deploy, rollback, incident, rotation |
| M8-07 | Article draft | Methodology, results, limitations |
| M8-08 | Release | Tag `v1.0.0`, GitHub Release |

### Exit criteria

- [ ] Fresh clone → one command local run.
- [ ] Public demo is reachable over HTTPS.
- [ ] Deploy workflow succeeds from `main`.
- [ ] Rollback test succeeds.
- [ ] Backup restore test succeeds.
- [ ] README and article facts match the artifacts.
- [ ] `v1.0.0` release exists.

## 12. Dependency graph

```text
M0
 └── M1
      ├── M2
      │    └── M3
      │         └── M4
      │              ├── M5
      │              │    └── M6
      │              └── M7
      │                   └── M8
      └───────────────────┘
```

M7 needs M1 (schema/seed) and M4 (order logic). It can start after M4, in
parallel with M5/M6 if time allows.

## 13. Weekly plan template

```text
Week:
Milestone:
Goal for the week:
Issues selected:
- [ ] #...
- [ ] #...
Risks:
Demo evidence:
Next week:
```

Keep this in the issue comments or a weekly note. Do not create a separate
process tool.

## 14. Change control

If a milestone is slipping:

1. Reduce scope, not quality.
2. Move non-critical tasks to v1.1.
3. Record the change in `docs/11-DECISIONS.md`.
4. Update the milestone due date.
5. Do not silently drop acceptance criteria.

If a new requirement affects architecture, auth, payments, data model,
benchmark fairness, or deployment, write an ADR first.
