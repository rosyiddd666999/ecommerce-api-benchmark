# Niche E-Commerce REST API

A portfolio-grade e-commerce REST API rewrite, built with Bun, ElysiaJS,
TypeScript, Drizzle, MySQL, Redis, MinIO, Stripe, and Docker. The project also
contains a reproducible benchmark comparing ElysiaJS, FastAPI, and Axum.

## Status

The repository is in transition from M0 to M1. The legacy Express + Sequelize
application has been archived under the tag `archive/express-v1` and removed from
`main`.

The target API, worker, benchmark apps, and local Compose stack are created in
M1 and later milestones. The engineering handbook, issue templates, and CI/CD
scaffolding are ready first so every change has a contract and a review path.

See [`docs/05-ROADMAP.md`](docs/05-ROADMAP.md) for the 18–24 week plan.

## What will be built

- Auth with JWT access/refresh tokens and customer/admin RBAC.
- Catalog with categories, products, pagination, filtering, and MinIO uploads.
- Cart, coupons, checkout, stock reservation, and idempotent orders.
- Stripe Checkout plus a deterministic mock provider for tests.
- Orders, reviews, Stripe webhooks, and an outbox worker.
- Pino logs, Prometheus metrics, and a basic Grafana dashboard.
- A two-track benchmark: fair framework comparison and production overhead.

## Engineering handbook

| Document | Contents |
|---|---|
| [`docs/README.md`](docs/README.md) | Index and non-negotiable rules |
| [`docs/01-WORKFLOW.md`](docs/01-WORKFLOW.md) | Branch, commit, PR, release, hotfix |
| [`docs/02-ISSUES.md`](docs/02-ISSUES.md) | Milestones, labels, templates, DoR/DoD |
| [`docs/03-LOCAL-DEV.md`](docs/03-LOCAL-DEV.md) | Local setup, services, env, testing |
| [`docs/04-CI-CD.md`](docs/04-CI-CD.md) | GitHub Actions, deploy, rollback, secrets |
| [`docs/05-ROADMAP.md`](docs/05-ROADMAP.md) | M0–M8 scope and exit gates |
| [`docs/06-JUNIOR-PLAYBOOK.md`](docs/06-JUNIOR-PLAYBOOK.md) | Literal day-to-day execution loop |
| [`docs/07-API-CONTRACT.md`](docs/07-API-CONTRACT.md) | Endpoints, envelopes, auth, errors |
| [`docs/08-DATA-MODEL.md`](docs/08-DATA-MODEL.md) | Schema, indexes, migrations, seed |
| [`docs/09-BENCHMARK.md`](docs/09-BENCHMARK.md) | Benchmark protocol and reporting |
| [`docs/10-RUNBOOK.md`](docs/10-RUNBOOK.md) | VPS, deploy, backup, incidents |
| [`docs/11-DECISIONS.md`](docs/11-DECISIONS.md) | Decision log and ADR index |

## Target stack

| Layer | Choice |
|---|---|
| Runtime | Bun 1.3 |
| API | ElysiaJS + TypeScript |
| Database | MySQL 8.4 + Drizzle ORM |
| Cache/queue | Redis 7 + BullMQ |
| Object storage | MinIO (S3-compatible) |
| Payments | Stripe + mock provider |
| Observability | Pino, Prometheus, Grafana |
| Local infra | Docker Compose |
| Production | Single VPS, Docker Compose, Caddy |
| CI/CD | GitHub Actions, GHCR, SSH deploy |

## Target layout

```text
apps/api-elysia/
benchmarks/api-elysia-raw/
benchmarks/api-fastapi/
benchmarks/api-rust-axum/
benchmarks/shared/
benchmarks/k6/
benchmarks/seed/
infra/
docs/
scripts/
docker-compose.yml
```

## Quick start

These commands are the target contract and become available in M0/M1:

```bash
cp .env.example .env
bun install
docker compose --profile core up -d
bun run db:migrate
bun run db:seed
bun run dev
```

- API: `http://localhost:3000`
- Health: `http://localhost:3000/health`
- Readiness: `http://localhost:3000/ready`
- OpenAPI UI: `http://localhost:3000/docs`

Read [`docs/03-LOCAL-DEV.md`](docs/03-LOCAL-DEV.md) before starting.

## Benchmark

The benchmark is not a marketing claim. It follows
[`docs/09-BENCHMARK.md`](docs/09-BENCHMARK.md) and publishes raw artifacts under
`benchmarks/results/`.

Track A compares ElysiaJS, FastAPI, and Axum with identical endpoints, dataset,
pool size, worker count, and no production middleware. Track B compares Elysia
raw against the real production Elysia app with auth, rate limiting,
idempotency, transactions, cache, metrics, and logs.

Results will be published after M7. Performance benchmarks never run on
GitHub-hosted runners.

## Contributing

Read [`CONTRIBUTING.md`](CONTRIBUTING.md) and
[`docs/06-JUNIOR-PLAYBOOK.md`](docs/06-JUNIOR-PLAYBOOK.md). Every change starts
with an issue and ends with a green `CI required` check.

## Security

Do not open public issues for vulnerabilities. See [`SECURITY.md`](SECURITY.md).

## Legacy code

The Express version is preserved in git history and will be tagged
`archive/express-v1`. It is not the target architecture and is not deployed.
