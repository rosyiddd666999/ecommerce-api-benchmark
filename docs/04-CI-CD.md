# 04 — CI/CD and GitHub Automation

This document describes the GitHub Actions setup in `.github/workflows/`.
The goal is a pipeline that a junior developer or low-reasoning model can
operate without guessing, and that a recruiter can inspect as evidence of
production discipline.

## 1. Workflow inventory

| File | Trigger | Purpose |
|---|---|---|
| `ci.yml` | PR to `main`, push to `main`, manual | Lint, typecheck, unit/integration tests, Docker build, benchmark contract tests |
| `deploy.yml` | CI success on `main`, manual | Build and push image to GHCR, deploy to VPS |
| `benchmark.yml` | Manual only | Run k6 on a dedicated self-hosted runner |
| `release.yml` | Tag `v*` | Create a GitHub Release with generated notes |
| `codeql.yml` | PR, push `main`, weekly | CodeQL static analysis |
| `security.yml` | PR, push `main`, weekly | Dependency audit and Trivy report |

The workflows are designed to be safe in the transition period:

- The API jobs run only when `apps/api-elysia/package.json` exists.
- The benchmark jobs run only when the benchmark app directories exist.
- The deploy job runs only when the API Dockerfile and production compose file
  exist.
- `ci-required` always runs and is the only required branch-protection check.

## 2. Required checks and branch protection

Only one check is required:

```text
CI required
```

Reasons:

- GitHub treats skipped required checks as not successful. If every job is a
  required check and a path filter skips one, the PR cannot merge.
- Job names may change. A stable summary job avoids breaking branch protection.
- `ci-required` fails if any actual job failed or was cancelled. It allows jobs
  that were intentionally skipped because the relevant directory does not exist
  yet.

Never add individual jobs as required checks. Add only `CI required`.

## 3. CI job graph

```text
preflight
  ├── pr-title            (pull_request only)
  ├── lint-typecheck      (if apps/api-elysia exists)
  ├── test-unit           (if apps/api-elysia exists, --randomize --coverage)
  ├── test-integration    (if apps/api-elysia exists, --coverage)
  │     └── coverage-gate (enforces >= 80% service-layer line coverage)
  ├── build               (if apps/api-elysia exists)
  └── bench-contract      (if benchmark apps exist)
        │
        └── ci-required   (always runs, required check)
```

### `preflight`

Checks which parts of the monorepo exist and emits `has_api`, `has_docker`, and `has_bench`.
This is a transition guard, not a permanent path filter. Once the monorepo is
fully populated, the jobs run on every PR.

### `pr-title`

Validates that the PR title follows Conventional Commits. Runs only on
`pull_request`.

### `lint-typecheck`

- Sets up Bun from `.bun-version`.
- Restores the Bun install cache.
- `bun install --frozen-lockfile`
- `bun run lint`
- `bun run typecheck`
- Drizzle migration drift check (`bun run db:generate`, failing if tracked or untracked changes appear under `apps/api-elysia/drizzle/`)

### `test-unit`

- Sets up Bun and cache.
- `bun install --frozen-lockfile`
- `bun test --cwd apps/api-elysia test/unit --randomize --coverage --coverage-dir=coverage/unit`
- Uploads `apps/api-elysia/coverage/unit/lcov.info` as artifact `unit-coverage` (`if-no-files-found: error`).

### `test-integration`

Uses GitHub Actions service containers:

- MySQL 8.4 with health check.
- Redis 7 with health check.
- MinIO started with `docker run` because service containers cannot override the
  MinIO server command.
- Creates the test bucket with `pgsty/mc`.
- Runs migrations and the test seed.
- Runs `bun run --cwd apps/api-elysia test:integration:coverage` and uploads `apps/api-elysia/coverage/integration/lcov.info` as artifact `integration-coverage`.

Environment variables are test-only and never production secrets. Stripe tests
use `MockPaymentProvider` plus a test webhook secret.

### `coverage-gate`

- Downloads `unit-coverage` and `integration-coverage` artifacts.
- Runs `apps/api-elysia/scripts/check-coverage.ts` to merge LCOV line hits across
  unit and integration suites and fails if overall service-layer line coverage
  (`src/async`, `src/auth`, `src/cache`, `src/catalog`, `src/commerce`,
  `src/lifecycle`, `src/media`, `src/metrics`, `src/rate-limit`, `src/users`)
  drops below **80%**.
- Appends a visual coverage breakdown (Mermaid `xychart-beta` chart, domain summary
  table, and collapsible per-file LCOV table) directly to `$GITHUB_STEP_SUMMARY`.
- Generates a browsable HTML report via `lcov` (`genhtml`) and uploads both
  `merged-lcov` and `service-coverage-html` workflow artifacts (`retention-days: 7`).

### `build`

- Builds `apps/api-elysia/Dockerfile` with Buildx from the repository root so the
  workspace lockfile is available.
- Does not push.
- Uses GitHub Actions cache.
- Runs a small image smoke test.

### `bench-contract`

Runs only when benchmark apps exist:

- FastAPI: `uv sync --frozen`, `ruff check`, `ruff format --check`, `pytest`.
- Axum: `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`.
- Shared contract tests: validates that all three apps return the same JSON
  shape for the three benchmark endpoints.

Performance tests are never run here. See section 9.

### `ci-required`

Runs with `if: always()`. It fails if any job result is `failure` or
`cancelled`. It allows `skipped` results. This is the required check.

## 4. CI environment variables

These are safe test values, not secrets:

```text
APP_URL=http://127.0.0.1:3000
API_URL=http://127.0.0.1:3000
ALLOWED_ORIGINS=http://localhost:3001
COOKIE_SECURE=false
DATABASE_URL=mysql://root:root@127.0.0.1:3306/app_test
REDIS_URL=redis://127.0.0.1:6379
S3_ENDPOINT=http://127.0.0.1:9000
S3_PUBLIC_ENDPOINT=http://127.0.0.1:9000
S3_ACCESS_KEY=minioadmin
S3_SECRET_KEY=minioadmin
S3_BUCKET=ecommerce-test
JWT_ACCESS_SECRET=ci-test-access-secret
JWT_REFRESH_SECRET=ci-test-refresh-secret
PAYMENT_PROVIDER=mock
STRIPE_SECRET_KEY=sk_test_ci
STRIPE_WEBHOOK_SECRET=whsec_test_ci
NODE_ENV=test
```

Do not use production secrets in PR workflows. Fork PRs do not receive GitHub
secrets, and you should never use `pull_request_target` to expose them.

## 5. Caching, concurrency, and permissions

### Caching

- Bun install cache: `~/.bun/install/cache`, keyed by lockfile and
  `package.json` files.
- Docker layers: `cache-from: type=gha`, `cache-to: type=gha,mode=max`.
- Rust: `Swatinem/rust-cache`, scoped to the benchmark crate.
- Python: `astral-sh/setup-uv` with cache enabled.

### Concurrency

CI:

```yaml
concurrency:
  group: ci-${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true
```

Deploy:

```yaml
concurrency:
  group: deploy-production
  cancel-in-progress: false
```

Never cancel a deploy in progress. A cancelled deploy can leave the server in a
partially updated state.

### Permissions

Default workflow permission: `contents: read`.

Only the deploy build job receives `packages: write`. Security workflows may
receive `security-events: write` to upload SARIF results. Do not grant broad
write permissions at the workflow level.

## 6. Deploy workflow

### Trigger

`deploy.yml` runs when the CI workflow completes successfully on `main`.

It also supports manual `workflow_dispatch`. Manual deployment redeploys the
current `main` commit; it does not accept arbitrary tags by default.

### Guard

Before building, a guard job checks:

- `apps/api-elysia/Dockerfile` exists.
- `infra/docker-compose.prod.yml` exists.
- `infra/Caddyfile` exists.
- `infra/scripts/deploy.sh` exists.
- `infra/scripts/backup.sh` exists.

If not, the deploy is skipped with a notice. This prevents failures during the
M0/M1 transition. The guard also refuses to deploy a commit that is not the
current `main` HEAD, so a stale workflow run cannot overwrite a newer deploy.

Additionally, the SSH `deploy` job requires repository variable
`DEPLOY_ENABLED=true`. While `DEPLOY_ENABLED` is unset or `false` (during M1–M7),
the workflow still builds and pushes the immutable image to GHCR, while skipping
the VPS SSH step cleanly without failing on missing VPS secrets.

### Build and push

- Registry: GHCR.
- Image: `ghcr.io/<owner>/<repo>/api-elysia`.
- Tags:
  - `sha-<short>` — immutable, used for deployment and rollback.
  - `latest` — convenience only; never deployed.
- Release tags (`vX.Y.Z`) mark a release but do not build a separate image.
- Platforms: `linux/amd64`.
- Provenance and SBOM: enabled.
- Cache: GitHub Actions cache.

The deployed tag is the `sha-<short>` tag, never `latest`.

### Deploy over SSH

The workflow uploads these files to the VPS:

- `infra/docker-compose.prod.yml`
- `infra/Caddyfile`
- `infra/scripts/deploy.sh`
- `infra/scripts/backup.sh`
- `infra/prometheus/prometheus.yml`
- `infra/grafana/provisioning/datasources/prometheus.yml`
- `infra/grafana/provisioning/dashboards/dashboards.yml`
- `infra/grafana/provisioning/dashboards/api-overview.json`

It then runs the remote deploy script with `IMAGE_TAG`, `API_IMAGE_BASE`, and
`DOMAIN`.

The remote script:

1. Loads `.env.production`.
2. Records the previous image tag for rollback.
3. Pulls the new API and worker images.
4. Starts MySQL, Redis, and MinIO so the backup can run.
5. Backs up MySQL with `mysqldump`.
6. Initializes the MinIO bucket and public-read policy.
7. Runs database migrations as a one-off container.
8. Starts `api` and `worker` with `--wait`, then starts Caddy, Prometheus, and
   Grafana.
9. Calls `https://<domain>/ready` with retries.
10. Rolls back to the previous app image if the health check fails.
11. Prunes images older than 7 days.

Database restore is not automatic. If a migration is destructive and the app
must be rolled back, restore the database backup manually. This is why
migrations must be backward-compatible.

### Why not Watchtower

Watchtower is acceptable for a demo, but it is not the primary deployment
mechanism:

- It does not run migrations.
- It does not health-check the new version before declaring success.
- It does not roll back.
- It can restart containers during a schema change.

Use the SSH deploy script. Watchtower may be added later as an optional
convenience for a staging demo, never for production.

### Why not a self-hosted runner on the production VPS

A self-hosted runner executes workflow code on your server. On a public
repository, a misconfigured runner could be exploited by a malicious pull
request. Use it only for manual workflows or main-branch-only workflows, and
prefer SSH deployment for v1.

For the benchmark runner, use a separate machine or a dedicated runner with
`workflow_dispatch` only. Never attach it to `pull_request`.

## 7. Secrets

### GitHub Environment `production`

Store these in the `production` environment, restricted to the `main` branch:

| Secret | Purpose |
|---|---|
| `VPS_HOST` | VPS hostname or IP |
| `VPS_USER` | Non-root deploy user |
| `VPS_SSH_KEY` | Private deploy key |
| `VPS_KNOWN_HOSTS` | Pinned host keys; prevents MITM |

Also create an environment variable, not a secret:

| Variable | Purpose |
|---|---|
| `DOMAIN` | Public API domain used by the environment URL and deploy script |

And set this **repository** variable when ready to enable VPS SSH deployment (M8):

| Variable | Purpose |
|---|---|
| `DEPLOY_ENABLED` | Set to `true` to run the SSH `deploy` job; leave unset/`false` during M1–M7 |

If the GHCR package is private, also add a `GHCR_PAT` with `read:packages` and
log in on the VPS. If the package is public, no token is needed.

### VPS runtime secrets

Runtime application secrets live in `/opt/niche-ecommerce/.env.production`:

- Database passwords
- Redis password
- MinIO credentials
- JWT secrets
- Stripe secret key and webhook secret
- SMTP credentials
- Grafana admin password

Rules:

- `chmod 600 .env.production`.
- Never commit it.
- Never print it in CI logs.
- Rotate a secret immediately if it is exposed.
- Keep a sealed copy in a password manager or encrypted backup.

### Repository secrets vs environment secrets

Prefer environment secrets for deployment. Repository secrets are visible to all
workflows in the repository, which is broader than necessary.

## 8. Database migrations in CI/CD

### Rules

1. Every schema change has a committed migration.
2. Migrations are forward-only. Never edit a migration that has been applied.
3. Use expand/contract for breaking changes:
   - Add new column/table.
   - Deploy code that writes both old and new.
   - Backfill.
   - Remove old column/table in a later release.
4. Back up before applying migrations in production.
5. Test migrations on a fresh database in CI.
6. Do not run destructive migrations automatically without a backup.

### CI check

The `lint-typecheck` job runs:

```bash
bun run db:generate
git diff --exit-code -- apps/api-elysia/drizzle
test -z "$(git status --porcelain -- apps/api-elysia/drizzle)"
```

If this fails, a change was made under `apps/api-elysia/src/db/schema/` without
committing the generated migration. Run `bun run db:generate`, review the
generated SQL under `apps/api-elysia/drizzle/`, and commit all generated files
in the same PR.

### Production sequence

```text
backup → migrate → deploy app → health check → success
```

If migration fails, the deploy stops before touching the running app. If the app
fails after a successful migration, the app image rolls back. If the migration
is not backward-compatible, restore the backup manually.

## 9. Benchmark workflow

Performance benchmarks must run on a controlled host, not on GitHub-hosted
runners.

- Workflow: `benchmark.yml`.
- Trigger: `workflow_dispatch` only.
- Runner: self-hosted with labels `self-hosted`, `linux`, `benchmark`.
- Inputs: scenario and number of runs.
- Output: `benchmarks/results/` uploaded as an artifact.

Never run this workflow on a pull request. Never attach the benchmark runner to
a public repository's PR events.

## 10. Release workflow

`release.yml` runs on tags matching `v*`.

It creates a GitHub Release with generated notes:

```bash
gh release create "$GITHUB_REF_NAME" --generate-notes --verify-tag
```

Tags do not deploy. Deployment already happened from `main`. Tags mark a
release and provide a human-readable changelog.

## 11. Security automation

### Dependabot

`.github/dependabot.yml` updates:

- Bun/npm dependencies at the root and in the API app.
- GitHub Actions.
- Docker base images.
- Python dependencies in the FastAPI app.
- Rust dependencies in the Axum app.

Run weekly, grouped, with a PR limit to avoid noise.

### CodeQL

`codeql.yml` scans JavaScript/TypeScript on PRs, `main`, and weekly. Python can
be added when the FastAPI app is mature. Rust support depends on GitHub's CodeQL
coverage; do not block on it.

### Dependency review

`security.yml` runs `actions/dependency-review-action` on PRs. It blocks new
high-severity vulnerable dependencies.

### Trivy

`security.yml` scans the repository filesystem and uploads SARIF results to the
GitHub Security tab. Start in report-only mode. Move to blocking after the
baseline is clean.

### Secret scanning

Enable in repository settings:

- Secret scanning.
- Push protection.
- Private vulnerability reporting.
- Dependabot alerts.

These are repository settings, not workflow files. See
[`10-RUNBOOK.md`](./10-RUNBOOK.md) for the checklist.

## 12. Common CI failures

### `bun install --frozen-lockfile` fails

Cause: `bun.lock` is outdated or missing.

Fix:

```bash
bun install
git add bun.lock
git commit -m "chore(deps): update bun lockfile"
```

### MySQL service unhealthy

Cause: first boot is slow, wrong health command, or port conflict.

Fix:

- Increase health retries.
- Confirm `MYSQL_ROOT_PASSWORD` and `MYSQL_DATABASE`.
- Check the service logs in the job output.

### Redis service unhealthy

Cause: wrong image tag or health command.

Fix: use `redis:7-alpine` and `redis-cli ping`.

### MinIO bucket missing

Cause: bucket creation step failed or used the wrong network.

Fix: use `--network host` for `mc`, verify credentials, and wait for
`http://127.0.0.1:9000/minio/health/live`.

### Integration tests pass locally but fail in CI

- Check `DATABASE_URL` points to `app_test`, not `ecommerce`.
- Check migrations and test seed ran.
- Check tests do not depend on execution order.
- Run integration tests with concurrency 1 if they share tables.

### Deploy fails at health check

- Check `docker compose logs api worker`.
- Check `/ready` dependencies: MySQL, Redis, MinIO.
- Check `.env.production` values.
- Check Caddy can reach `api:3000`.
- Rollback should have run; verify the previous image is active.

### Deploy skipped with a notice

Cause: guard did not find the Dockerfile or production compose file. This is
expected before M1/M8. Do not force it; finish the missing milestone work.

## 13. CI/CD rules

1. Do not weaken tests or lint rules to make CI pass.
2. Do not add secrets to workflow files.
3. Do not use `pull_request_target` with PR code and secrets.
4. Do not deploy `latest`; deploy `sha-<short>`.
5. Do not skip the health check.
6. Do not run `docker compose down -v` on production.
7. Do not run benchmarks on GitHub-hosted runners.
8. Do not attach a self-hosted runner to public PR events.
9. Keep CI under 10 minutes; split or cache before adding more jobs.
10. Every new workflow needs a section in this document.
