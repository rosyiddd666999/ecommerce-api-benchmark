# 11 — Decision Log

This is the index of architectural and process decisions. Detailed records live
in `docs/adr/`. A decision is not official until it is written here and, for
architectural decisions, in an ADR.

## 1. Decision statuses

| Status | Meaning |
|---|---|
| Proposed | Under discussion; do not implement yet |
| Accepted | Approved; implementation must follow it |
| Superseded | Replaced by a newer ADR; keep for history |
| Deprecated | Still true but should not be used for new work |

## 2. Accepted decisions

| ID | Decision | Why | Consequences | Revisit |
|---|---|---|---|---|
| ADR-0001 | Rewrite Express app as Bun + Elysia monorepo | Type safety, speed, one toolchain, benchmark value | Old code archived, not migrated | After v1 |
| ADR-0002 | Single VPS with Docker Compose + Caddy | Low cost, simple ops, enough for portfolio | Single point of failure; manual scaling | If real traffic grows |
| ADR-0003 | JWT access + refresh, RBAC | Stateless access, revocable refresh, mobile-friendly | Need token rotation and revocation table | v1.1 |
| ADR-0004 | Two-track benchmark | Fair framework comparison plus honest production cost | More work; must publish methodology | Every benchmark release |
| ADR-0005 | Pino + Prometheus + Grafana, defer OTel | Enough visibility at low cost | No distributed tracing in v1 | v1.1 |
| ADR-0006 | Stripe + mock, no Midtrans | Global portfolio, testable without live keys | Not localized to Midtrans | If targeting Indonesia |
| ADR-0007 | MinIO presigned PUT, defer processing | Cheap, S3-compatible, no server upload proxy | No resize/WebP/orphan cleanup in v1 | v1.1 |
| ADR-0008 | GitHub Flow, no `develop` branch | Small team, fast feedback, less drift | Must keep `main` green | If team grows |
| ADR-0009 | Fresh schema and deterministic seed | Avoid legacy bugs and migration debt | No production data migration | N/A |
| ADR-0010 | Deploy immutable `sha-<short>` images | Reproducible rollback | Need image retention policy | After v1 |

## 3. Process decisions

| Decision | Rule |
|---|---|
| Branching | Short-lived branches from `main`; squash merge; delete branch |
| Commit format | Conventional Commits; PR title validated in CI |
| Required check | Only `CI required` is required in branch protection |
| Issue tracking | One issue per deliverable; milestones M0–M8 |
| Definition of Ready/Done | See `02-ISSUES.md` |
| API contract | `07-API-CONTRACT.md` is frozen per version |
| Data model | `08-DATA-MODEL.md` plus migrations are the source of truth |
| Benchmark | Only results produced by `09-BENCHMARK.md` may be published |
| Secrets | Never in git; production env only on the host |
| Deploy | CI must pass; image immutable; health check and rollback required |
| Legacy removal | Tag `archive/express-v1` before deleting old code |

## 4. Resolved open questions

| Question | Decision | Where |
|---|---|---|
| JSON casing | `snake_case` in DB and API | `07-API-CONTRACT.md` |
| Refresh token transport | HttpOnly cookie plus body for mobile | `07-API-CONTRACT.md` |
| API prefix | `/api/v1` | `07-API-CONTRACT.md` |
| Success envelope | `{ data, meta? }` | `07-API-CONTRACT.md` |
| Error envelope | `{ error: { code, message, request_id, details? } }` | `07-API-CONTRACT.md` |
| Money type | Integer IDR | `07`, `08` |
| Password hashing | Argon2id, 19 MiB, timeCost 2 | `08` |
| Shipping fee | Flat `SHIPPING_FLAT_IDR` | `07` |
| Object uploads | Public `S3_DOMAIN`, signed with `S3_PUBLIC_ENDPOINT` | `10`, ADR-0007 |
| Pagination | Page/limit, max 100 | `07` |
| Cart checkout | Cart or direct items | `07` |
| Idempotency | `Idempotency-Key` on `POST /orders` | `07` |
| Stock reservation | `SELECT ... FOR UPDATE` in transaction | `07`, `08` |
| Rate limiting | Redis-backed, per-route limits | `07` |
| Benchmark cache | Track A no cache; Track B warm/cold separate | `09` |
| Benchmark apps | Sequential, one at a time | `09` |
| Deployment trigger | CI success on `main` | `04` |

## 5. Deferred to v1.1

| Item | Reason |
|---|---|
| OpenTelemetry + Tempo | Cost and complexity; logs/metrics enough for v1 |
| Image resize, WebP conversion, orphan cleanup | Presigned upload is enough for portfolio |
| Forgot/reset password | Needs email deliverability and token design |
| Admin user CRUD | Admin seed and profile endpoints are enough for v1 |
| Full PRD social login | Out of scope |
| Multi-warehouse inventory | Out of scope |
| Refund automation | Manual Stripe dashboard in v1 |
| Coupon quota restoration on cancellation | Known limitation; document in release notes |
| API v2 | Only when a breaking change is required |

## 6. How to change a decision

1. Open an issue with the problem, constraints, and options.
2. Write a new ADR using `docs/adr/0000-template.md`.
3. Mark the old ADR `Superseded by ADR-XXXX` if applicable.
4. Update this log and any affected docs.
5. Get review from the maintainer.
6. Implement only after the ADR is accepted.

Do not change architecture silently in a code PR. A code PR that contradicts an
accepted ADR must be rejected or accompanied by a new ADR.
