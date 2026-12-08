# Benchmark Fairness & Methodology Checklist (`M7`)

This document records the signed methodology audit for benchmark artifact set
[`benchmarks/results/2026-12-08T045012Z/`](results/2026-12-08T045012Z/SUMMARY.md)
in accordance with [`docs/09-BENCHMARK.md`](../docs/09-BENCHMARK.md) §9 & §11.

## 1. Fairness Invariants Checklist

- [x] **One application runs at a time:** `docker-compose.bench.yml` isolates each target behind dedicated Compose profiles (`elysia-raw`, `fastapi`, `rust-axum`, `elysia-prod`); the runner explicitly stops and removes each container before starting the next.
- [x] **Single process per target & uniform cgroups:** All applications run as a single container (`--cpus=2.0`, `--memory=1g`), sharing identical MySQL 8.4 (`1.5 CPU / 2g`, `max_connections=100`) and Redis 7 (`0.25 CPU / 256m`) containers.
- [x] **Same database pool size (`10`):**
  - `api-elysia-raw` (`mysql2/promise`): `connectionLimit = 10`
  - `api-fastapi` (SQLAlchemy Async + `asyncmy`): `pool_size = 10, max_overflow = 0`
  - `api-rust-axum` (SQLx MySQL): `min_connections = 10, max_connections = 10`
  - `apps/api-elysia` Track B (`mysql2` + Drizzle): `connectionLimit = 10`
- [x] **Identical schema, indexes, and dataset:** Migrated via `apps/api-elysia/drizzle/` and seeded via `bun run db:seed:bench` (`50` categories, `10,000` products, `1,000` users, `5` coupons; products `1..100` in `category_id=1` with `quantity=1,000,000`).
- [x] **Identical contract parity & payloads:** Verified live against MySQL 8.4 via `bun run bench:contract` (`benchmarks/shared/contract-runner.ts`), enforcing identical JSON fields, sorted `SELECT ... FOR UPDATE` locking, integer half-up 2% tax, canonical SHA-256 idempotency hashes, and `{ error: { code, message, request_id } }` envelopes.
- [x] **Unmodified k6 scripts across all apps:** All targets executed the exact same scripts (`benchmarks/k6/health.js`, `read.js`, `write.js`), switching Track B auth solely via `AUTH_TOKEN` environment injection.
- [x] **Track A exclusions verified:** `api-elysia-raw`, `api-fastapi`, and `api-rust-axum` exclude JWT auth middleware, rate limiting, access logging (`--no-access-log` for Granian), tracing, and Redis caching.
- [x] **Production security guard verified:** All comparators reject startup when `NODE_ENV=production` and `BENCHMARK_MODE=true`; `apps/api-elysia` rejects `X-Benchmark-User` when `BENCHMARK_MODE=false`.
- [x] **Clean state between write runs:** `./benchmarks/seed/reset.sh` truncated transactional tables, restored stock for products `1..100`, flushed Redis, and ran `ANALYZE TABLE` before each write warmup and every measured write/hot run.
- [x] **Randomized app ordering & repeated runs:** Scenario execution order was shuffled deterministically (`seed: 1409082569`), with warmup (`20s`), `3` measured runs (`60s` each), and cooldown (`20s`), reporting median and min–max ranges.
- [x] **All raw artifacts committed:** [`meta.json`](results/2026-12-08T045012Z/meta.json), [`calibration.json`](results/2026-12-08T045012Z/calibration.json), [`docker-stats.txt`](results/2026-12-08T045012Z/docker-stats.txt), [`summary.json`](results/2026-12-08T045012Z/summary.json), [`results.csv`](results/2026-12-08T045012Z/results.csv), [`SUMMARY.md`](results/2026-12-08T045012Z/SUMMARY.md), and 48 raw k6 summary JSON files are committed on `main`.

## 2. Explicit Disclosures & Known Limitations

1. **Co-located load generator:** `k6` (`grafana/k6:0.54.0`, pinned to `1.0 CPU`) ran on the same host (`AMD Ryzen 3 7320U`, `8 vCPU`, `7.0 GiB RAM`). Results are strictly labeled `co-located` and must never be directly merged with isolated remote-VPS runs.
2. **Local host memory & duration parameters:** To avoid desktop RAM swap distortion on `7.0 GiB` total host memory while validating `M7`, runs used `MYSQL_BUFFER_POOL_SIZE=512M` and `3 × 60s` runs (`20s` warmup/cooldown). Full `120s` + `1G` remote-VPS benchmark execution is scoped to dedicated VPS provisioning in `M8`.
3. **Runtime concurrency model:** Bun (`api-elysia-raw` / `api-elysia-prod`) runs a single JS event loop, Granian (`api-fastapi`) runs `--workers 1` ASGI worker, and Rust Axum (`api-rust-axum`) runs multi-threaded Tokio inside the same `2.0 CPU` cgroup quota.
4. **Warm Docker layer cache timing:** `buildTimeMs` values in `meta.json` (`2.2s–7.5s`) reflect cached rebuilds immediately following contract parity image builds rather than uncached clean builds.
5. **Saturated cases disclosed without filtering:** At calibrated rates (`855 req/s` read, `200 req/s` write/hot), `fastapi` saturated at `335.33 RPS` (read), `179.73 RPS` (write), and `99.29 RPS` (hot), and `elysia-prod-warm` saturated at `168.88 RPS` under single-row `product_id=1` lock contention. All error percentages (`<= 0.07%`) and elevated p95/p99 latencies are reported unmodified.

## 3. Sign-off

- **Baseline Commit:** `5742daa` (`ecommerce-bench`, `dirty` flag solely from untracked `calibration.json` inside `benchmarks/results/2026-12-08T045012Z/`)
- **Artifact Set:** `benchmarks/results/2026-12-08T045012Z`
- **Verified By:** Automated `bun run bench:contract`, `bun run bench:calibrate`, `bun run bench`, and `bun run bench:aggregate` pipeline (`2026-12-08`)
