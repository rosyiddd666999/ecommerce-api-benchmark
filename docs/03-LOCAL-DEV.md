# 03 — Local Development Guide

This guide describes the target local development environment. It is written so
that a junior developer or a low-reasoning model can set up and run the project
without guessing.

## 1. Prerequisites

| Tool | Version | Check |
|---|---|---|
| Git | 2.40+ | `git --version` |
| Bun | 1.3.14 (pinned in `.bun-version`) | `bun --version` |
| Docker Engine | 24+ | `docker --version` |
| Docker Compose | v2.20+ | `docker compose version` |
| GitHub CLI | 2.40+ | `gh --version` |
| MySQL client | 8.x, optional | `mysql --version` |
| Redis CLI | 7.x, optional | `redis-cli --version` |
| k6 | 0.50+, optional until M7 | `k6 version` |

Operating system:

- Linux is the primary target.
- macOS works for development but is not valid for official benchmarks.
- Windows must use WSL2 with Docker Desktop integration.

## 2. First-time setup

```bash
git clone https://github.com/rosyiddd666999/niche-ecommerce-rest-api.git
cd niche-ecommerce-rest-api

# Install dependencies at the workspace root
bun install

# Create local environment
cp .env.example .env
# Edit .env and fill local values. Never commit .env.

# Start local infrastructure
docker compose --profile core up -d

# Wait until MySQL, Redis, and MinIO are healthy
docker compose ps

# Prepare the database
bun run db:migrate
bun run db:seed

# Start the API in watch mode
bun run dev
```

Expected local endpoints after M1/M2:

| Service | URL | Credentials |
|---|---|---|
| API | `http://localhost:3000` | JWT from login |
| Health | `http://localhost:3000/health` | none |
| Readiness | `http://localhost:3000/ready` | none |
| OpenAPI | `http://localhost:3000/docs` | none |
| MySQL | `127.0.0.1:3306` | from `.env` |
| Redis | `127.0.0.1:6379` | from `.env` |
| MinIO API | `http://localhost:9000` | from `.env` |
| MinIO Console | `http://localhost:9001` | from `.env` |
| Mailpit SMTP | `127.0.0.1:1025` | none |
| Mailpit UI | `http://localhost:8025` | none |
| Prometheus | `http://localhost:9090` | profile `obs` |
| Grafana | `http://localhost:3001` | admin/admin locally |

## 3. Docker Compose profiles

The local `docker-compose.yml` (created in M1) uses profiles so the full
observability stack does not slow down daily work.

| Profile | Services | Use |
|---|---|---|
| `core` | mysql, redis, minio, mailpit | Daily development |
| `obs` | prometheus, grafana | Metrics and dashboard work |
| `bench` | benchmark apps, k6 support | Benchmark runs only |

Commands:

```bash
# Core services
docker compose --profile core up -d

# Core + observability
docker compose --profile core --profile obs up -d

# Stop everything but keep volumes
docker compose --profile core --profile obs down

# Stop and delete all local data (destructive)
docker compose --profile core --profile obs down -v
```

Never run `down -v` on the production server. It deletes MySQL, Redis, and
MinIO volumes.

### Container image contract

The production image is built from the repository root, not from the app
directory, so the Bun workspace lockfile is available:

```bash
docker build -f apps/api-elysia/Dockerfile -t local-test .
```

The image must use:

- `ENTRYPOINT ["bun"]`
- Default `CMD ["run", "start"]` for the API
- Worker command `["run", "start:worker"]`
- Migration command via `--entrypoint bun ... run db:migrate`

Keep the image non-root and do not bake `.env` or secrets into it.

## 4. Target scripts contract

The root `package.json` must expose these scripts. The CI pipeline calls them,
so their names are part of the contract.

### Root scripts

| Script | Behavior |
|---|---|
| `bun run dev` | Start the API in watch mode |
| `bun run lint` | Run Biome check across the monorepo |
| `bun run format` | Run Biome format with write |
| `bun run typecheck` | Run TypeScript type checking |
| `bun run test` | Run all tests |
| `bun run test:unit` | Unit tests only; no external services required |
| `bun run test:integration` | Integration tests; requires MySQL, Redis, MinIO |
| `bun run db:generate` | Generate a Drizzle migration from schema changes |
| `bun run db:migrate` | Apply pending migrations |
| `bun run db:seed` | Seed the development dataset |
| `bun run db:seed:test` | Seed a small deterministic test dataset |
| `bun run db:seed:bench` | Seed the deterministic benchmark dataset |
| `bun run bench` | Run the benchmark suite locally |

### App scripts (`apps/api-elysia/package.json`)

| Script | Behavior |
|---|---|
| `bun run dev` | API watch mode with hot reload |
| `bun run start` | Production start, no watch |
| `bun run start:worker` | Start the BullMQ worker process |
| `bun run typecheck` | `tsc --noEmit` |
| `bun run test:unit` | Unit tests |
| `bun run test:integration` | Integration tests |
| `bun run db:generate` | `drizzle-kit generate` |
| `bun run db:migrate` | `drizzle-kit migrate` |
| `bun run db:seed` | Development seed |
| `bun run db:seed:test` | Test seed |

Root scripts delegate with `bun run --cwd apps/api-elysia <script>`.

## 5. Environment variables

The full target list is defined in `.env.example`. The important groups are:

### Application

| Variable | Local default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | Use `production` only on the server |
| `PORT` | `3000` | API port |
| `APP_URL` | `http://localhost:3000` | Used in links and callbacks |
| `ALLOWED_ORIGINS` | `http://localhost:3001` | Comma-separated CORS origins |
| `LOG_LEVEL` | `debug` | `debug`, `info`, `warn`, `error` |
| `TRUST_PROXY` | `false` | Set `true` behind Caddy |

### Database

| Variable | Local default | Notes |
|---|---|---|
| `DATABASE_URL` | `mysql://app:app@127.0.0.1:3306/ecommerce` | Drizzle connection string |
| `DATABASE_POOL_SIZE` | `10` | Keep at 10 locally |
| `MYSQL_ROOT_PASSWORD` | `root` | Local only |
| `MYSQL_DATABASE` | `ecommerce` | Local only |
| `MYSQL_USER` | `app` | Local only |
| `MYSQL_PASSWORD` | `app` | Local only |

### Redis

| Variable | Local default | Notes |
|---|---|---|
| `REDIS_URL` | `redis://127.0.0.1:6379` | Cache, rate limit, queues |
| `REDIS_PASSWORD` | empty locally | Required in production |

### MinIO / S3

| Variable | Local default | Notes |
|---|---|---|
| `S3_ENDPOINT` | `http://127.0.0.1:9000` | MinIO API for server-side operations |
| `S3_PUBLIC_ENDPOINT` | `http://localhost:9000` | Endpoint used to sign browser upload URLs |
| `S3_REGION` | `us-east-1` | Required by S3 clients |
| `S3_ACCESS_KEY` | `minioadmin` | Local only |
| `S3_SECRET_KEY` | `minioadmin` | Local only |
| `S3_BUCKET` | `ecommerce` | Created by bootstrap |
| `S3_PUBLIC_URL` | `http://localhost:9000/ecommerce` | Public object prefix |

### Auth

| Variable | Local default | Notes |
|---|---|---|
| `JWT_ACCESS_SECRET` | random 32+ chars | Never reuse production |
| `JWT_ACCESS_TTL` | `15m` | Access token lifetime |
| `JWT_REFRESH_SECRET` | random 32+ chars | Separate from access secret |
| `JWT_REFRESH_TTL` | `7d` | Refresh token lifetime |
| `COOKIE_SECURE` | `false` | `true` in production |
| `COOKIE_DOMAIN` | empty | Set in production |

### Stripe

| Variable | Local default | Notes |
|---|---|---|
| `PAYMENT_PROVIDER` | `mock` | `mock` locally; `stripe` in production |
| `SHIPPING_FLAT_IDR` | `15000` | Flat shipping fee in IDR |
| `STRIPE_SECRET_KEY` | `sk_test_...` | Test mode only |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` | From Stripe CLI |
| `STRIPE_SUCCESS_URL` | `http://localhost:3001/checkout/success` | Frontend URL |
| `STRIPE_CANCEL_URL` | `http://localhost:3001/checkout/cancel` | Frontend URL |

### Queue and email

| Variable | Local default | Notes |
|---|---|---|
| `QUEUE_PREFIX` | `ecommerce` | BullMQ key prefix |
| `SMTP_HOST` | `127.0.0.1` | Mailpit |
| `SMTP_PORT` | `1025` | Mailpit |
| `SMTP_USER` | empty | Not needed locally |
| `SMTP_PASSWORD` | empty | Not needed locally |
| `EMAIL_FROM` | `no-reply@example.test` | Local sender |

### Observability

| Variable | Local default | Notes |
|---|---|---|
| `METRICS_ENABLED` | `true` | Expose `/metrics` |
| `OTEL_ENABLED` | `false` | Deferred to v1.1 |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | empty | Set when enabled |

### Feature flags and seed

| Variable | Local default | Notes |
|---|---|---|
| `RATE_LIMIT_ENABLED` | `true` | Disable only for focused local debugging |
| `RATE_LIMIT_AUTH_MAX` | `10` | Requests/min/IP on `/auth/*` |
| `RATE_LIMIT_ORDERS_MAX` | `30` | Requests/min/user on `POST /orders` |
| `RATE_LIMIT_PRODUCTS_MAX` | `120` | Requests/min/IP on `GET /products*` |
| `RATE_LIMIT_API_MAX` | `300` | Requests/min/user on other authenticated routes |
| `BENCHMARK_MODE` | `false` | Never enable in production |
| `ADMIN_EMAIL` | `admin@example.com` | Development seed admin |
| `ADMIN_PASSWORD` | `AdminPassword123!` | Local only; never reuse in production |
| `GRAFANA_ADMIN_PASSWORD` | `admin` | Local only |

Rules:

- `.env.example` contains placeholders only.
- `.env` is gitignored.
- Production secrets live in `/opt/niche-ecommerce/.env.production` on the VPS,
  not in GitHub and not in the repository.
- If a secret is accidentally committed, rotate it immediately and remove it
  from history. Do not just delete the line in a new commit.

## 6. Database workflow

### Apply migrations

```bash
bun run db:migrate
```

### Change the schema

1. Edit the Drizzle schema in `apps/api-elysia/src/db/schema/`.
2. Generate a migration:
   ```bash
   bun run db:generate
   ```
3. Inspect the generated SQL. Do not apply it blindly.
4. Apply it:
   ```bash
   bun run db:migrate
   ```
5. Commit both the schema change and the generated migration.
6. CI verifies that no uncommitted migration is missing.

### Seed

```bash
# Development dataset
bun run db:seed

# Small deterministic dataset for tests
bun run db:seed:test
```

Seed rules:

- Deterministic: fixed random seed, fixed IDs for benchmark categories and
  products.
- Idempotent: running twice must not create duplicates.
- Development seed: 50 categories, 10,000 products, 1,000 users.
- Test seed: at least 3 categories, 20 products, 5 users, 2 coupons.
- Passwords in seed use a precomputed hash or a low-cost hash, never bcrypt
  cost 12 for 1,000 users.

### Reset local database

```bash
docker compose --profile core down -v
docker compose --profile core up -d
bun run db:migrate
bun run db:seed
```

## 7. MinIO workflow

Open the console at `http://localhost:9001` and log in with `S3_ACCESS_KEY` /
`S3_SECRET_KEY`.

The bootstrap must create the bucket from `S3_BUCKET`. If it does not exist:

```bash
docker run --rm --network host \
  -e MC_HOST_local="http://minioadmin:minioadmin@127.0.0.1:9000" \
  pgsty/mc:RELEASE.2026-11-12T00-00-00Z mb --ignore-existing local/ecommerce
```

Presigned upload smoke test (after M3):

```bash
curl -X POST http://localhost:3000/api/v1/products/1/images/presign \
  -H "Authorization: Bearer <admin-token>" \
  -H "Content-Type: application/json" \
  -d '{"content_type":"image/jpeg","file_name":"cover.jpg"}'
```

Then PUT the returned URL with a real image file. Verify the object appears in
the MinIO console.

## 8. Testing

### Unit tests

```bash
bun run test:unit
```

Unit tests must not require MySQL, Redis, or MinIO. Use fakes for those
dependencies.

### Integration tests

```bash
docker compose --profile core up -d
DATABASE_URL="mysql://app:app@127.0.0.1:3306/ecommerce_test" bun run db:migrate
DATABASE_URL="mysql://app:app@127.0.0.1:3306/ecommerce_test" bun run db:seed:test
bun run test:integration
```

Integration tests use a dedicated database (`ecommerce_test`, initialized
automatically by Compose) or `TEST_DATABASE_URL` / `app_test` in CI. They refuse
to run against non-test databases such as `ecommerce`.

### Coverage

```bash
bun test --coverage
```

Target: at least 80% for service-layer code. Do not chase 100%.

### Watch mode

```bash
bun test --watch
```

## 9. Lint, format, and typecheck

```bash
bun run lint
bun run format
bun run typecheck
```

Rules:

- Biome is the formatter and linter. Do not add ESLint or Prettier unless an ADR
  changes the decision.
- TypeScript strict mode is required.
- Avoid `any`. If a third-party type is missing, use `unknown` and narrow it.
- Do not disable lint rules inline without a comment explaining why.

## 10. Running the benchmark locally

Benchmark work starts in M7.

```bash
# Start the shared database
docker compose --profile core up -d

# Seed the benchmark dataset
bun run db:seed:bench

# Start the three apps
docker compose --profile bench up -d

# Run a small smoke test
k6 run benchmarks/k6/smoke.js
```

Do not publish numbers from a laptop. Official runs happen on the dedicated
benchmark host described in [`09-BENCHMARK.md`](./09-BENCHMARK.md).

## 11. Troubleshooting

### Port already in use

```bash
lsof -i :3000
lsof -i :3306
lsof -i :6379
lsof -i :9000
```

Stop the conflicting process or change the local port. Do not change the shared
contract just to avoid a conflict.

### MySQL connection refused

```bash
docker compose ps mysql
docker compose logs mysql
```

Wait for the health check. MySQL takes longer on the first start.

### Redis connection refused

```bash
docker compose ps redis
docker compose logs redis
redis-cli ping
```

### MinIO bucket missing

Create it with the `mc` command in section 7. Confirm `S3_BUCKET` matches.

### Migration drift

Symptom: CI says a migration is missing, or the app fails because a column does
not exist.

```bash
bun run db:generate
git status
```

If a migration is generated unexpectedly, inspect it. Commit it only if the
schema change is intentional. Never edit an already-applied migration; create a
new one.

### Bun version mismatch

```bash
cat .bun-version
bun --version
```

Install the pinned version if they differ. CI and Docker use the same pinned
version.

### Docker out of disk

```bash
docker system df
docker image prune -f
docker builder prune -f
```

Do not run `docker system prune -a --volumes` unless you accept losing local
database data.

### Tests pass locally but fail in CI

Check:

- Same Bun version.
- Same environment variables.
- MySQL/Redis/MinIO are healthy.
- Tests do not depend on local time, order, or leftover data.
- Integration tests use the test database, not the development database.

## 12. Local Definition of Done

Before opening a PR, verify:

- [ ] `bun run lint` passes.
- [ ] `bun run typecheck` passes.
- [ ] `bun run test:unit` passes.
- [ ] `bun run test:integration` passes when the change touches DB/Redis/MinIO.
- [ ] The app starts with `bun run dev`.
- [ ] `/health` and `/ready` return 200.
- [ ] No secrets or `.env` files are staged.
- [ ] The PR description includes the test evidence.
