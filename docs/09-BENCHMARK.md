# 09 — Benchmark Protocol

The benchmark is a reproducible engineering experiment, not a marketing demo.
Every number in the README must be produced by this protocol. If a result cannot
be reproduced, it must not be published.

## 1. Questions

Track A answers:

> For the same CRUD workload and the same hardware, how do Bun + ElysiaJS,
> Python + FastAPI/Granian, and Rust + Axum compare on throughput, latency,
> memory, image size, build time, and code size?

Track B answers:

> How much does production machinery (auth, validation, rate limiting,
> idempotency, transactions, caching, metrics, structured logs) cost inside the
> Elysia implementation?

The benchmark does **not** claim that one language is universally better. It
reports the measured workload and configuration.

## 2. Non-negotiable rules

1. Same machine, same database version, same dataset, same indexes, same
   connection pool size, same worker count, same payloads.
2. One application runs at a time. No concurrent benchmark apps.
3. The load generator must not run on the same CPU cores as the target. Prefer a
   separate machine. If co-located, mark the result `co-located` and do not
   compare it with non-co-located runs.
4. Track A excludes auth, rate limiting, tracing, access logs, and response
   caching. Track A still uses the real HTTP stack, router, JSON serializer, and
   database driver.
5. Track B uses the real production middleware and cache. It is compared only
   with Elysia Track A, never with FastAPI or Axum.
6. Warm up every run. Run at least three measured runs. Randomize the order of
   apps between runs to reduce thermal and cache bias.
7. Reset the database and Redis between write runs. Do not reuse orders.
8. Report median and min/max. Never report only the best run.
9. Publish raw k6 summaries, configuration, image tags, commit SHA, and hardware.
10. If a run fails, report the failure. Do not silently discard it.

## 3. Hardware and topology

Reference target:

| Resource | Value |
|---|---|
| VPS | 4 vCPU, 8 GB RAM, 80 GB SSD |
| OS | Ubuntu 24.04 LTS |
| Docker | 29.x |
| MySQL | 8.4 LTS, `innodb_buffer_pool_size=1G` |
| Redis | 7.4 |
| Load generator | Separate 2 vCPU / 2 GB machine recommended |
| Network | Same region, wired; report RTT |

Container limits for the target:

| Service | CPU | Memory |
|---|---:|---:|
| Benchmark app | 2.0 | 1 GB |
| MySQL | 1.5 | 2 GB |
| Redis | 0.25 | 256 MB |
| MinIO | 0.25 | 256 MB |
| OS / Docker | remainder | remainder |

If the load generator is co-located, give k6 1 CPU and record the contention.
Do not mix co-located and remote results in the same table.

## 4. Applications

Directory layout:

```text
benchmarks/
  api-elysia-raw/         # raw Elysia comparator
  api-fastapi/            # FastAPI comparator
  api-rust-axum/          # Axum comparator
  shared/                 # fixtures and contract tests
  k6/
    read.js
    write.js
    ramp.js
  seed/
    seed.sql
  results/
    <timestamp>/
      meta.json
      read-summary.json
      write-summary.json
      docker-stats.txt
      images.txt
```

Track B uses `apps/api-elysia` directly; do not create a copy of the production
app under `benchmarks/`.

Version pinning:

- Bun version is in `.bun-version`.
- Python version and packages are pinned in `uv.lock` or `requirements.txt`.
- Rust toolchain is pinned in `rust-toolchain.toml`.
- Record the exact versions in `meta.json`.

## 5. Dataset

Use the same seed for all apps.

| Entity | Count |
|---|---:|
| Categories | 50 |
| Products | 10,000, distribution across categories |
| Users | 1,000 |
| Orders | 0 before each write run |

Requirements:

- Product IDs 1–100 have `quantity = 1,000,000` and `category_id = 1`.
- Product IDs 1–10,000 have deterministic titles, prices, and descriptions.
- Add indexes from `08-DATA-MODEL.md` before loading.
- Load with batched inserts, then run `ANALYZE TABLE`.
- MySQL buffer pool must be warm before the first measured run.

Seed command:

```bash
bun run db:seed:bench
```

The seed script must be idempotent and must print row counts.

## 6. Workloads

### Read: product list

```http
GET /products?category_id=1&page=1&limit=20&sort=id
```

Response must contain 20 products. The query uses
`idx_products_category_active_id`. No Redis cache in Track A.

### Read: health

```http
GET /health
```

Used to measure framework overhead without database work. Reported separately.

### Write: distributed orders

```http
POST /orders
X-Benchmark-User: 1
Idempotency-Key: <unique uuid>
Content-Type: application/json

{
  "items": [
    { "product_id": 1, "quantity": 1, "color": "black" }
  ],
  "shipping_address": {
    "recipient": "Benchmark",
    "phone": "0800000000",
    "street": "Jl. Benchmark 1",
    "city": "Bandung",
    "postal_code": "40123",
    "country": "ID"
  }
}
```

- Track A uses `X-Benchmark-User`; Track B uses a real access token.
- `product_id` is deterministically distributed across 1–100.
- Each request has a unique idempotency key.
- No coupon.
- Payment provider is `mock`; no external network call.

### Write: hot order

Same as distributed, but every request uses `product_id = 1`. This measures row
contention. Report separately; never mix it with the distributed result.

### Track A benchmark profile

All three apps implement the same profile:

- No authentication middleware. A fixed benchmark user ID is supplied through
  `X-Benchmark-User: 1`.
- The profile is enabled only when `BENCHMARK_MODE=true`.
- When the flag is false, the benchmark header is ignored and normal auth is
  required.
- No rate limiting.
- No tracing, access logs, or cache.
- JSON validation still runs for write requests.
- Same error envelope and status codes.
- No image or MinIO calls.

Security guard:

- `BENCHMARK_MODE` must be rejected in production. The server logs a fatal error
  and exits if `NODE_ENV=production` and `BENCHMARK_MODE=true`.
- CI contract tests assert that the benchmark header does not bypass auth when
  the flag is false.

### Track B production profile

Use the real Elysia API with:

- JWT auth.
- Rate limiting (`RATE_LIMIT_ENABLED=true`, with high env overrides such as
  `RATE_LIMIT_PRODUCTS_MAX=1000000` and `RATE_LIMIT_ORDERS_MAX=1000000` so Redis
  rate-limit execution stays in the critical path without returning `429`; record
  the exact values in `meta.json`).
- Idempotency.
- Validation.
- Transactions.
- Redis product cache.
- Pino logs at `info`.
- Prometheus metrics.
- No OTel exporter (deferred to v1.1), so the comparison stays within v1 scope.

Run two sub-cases:

- `elysia-prod-cache-warm`: Redis contains category 1 page 1.
- `elysia-prod-cache-cold`: Redis flushed before the run; use only for a separate
  cache-miss report.

Do not compare cache-cold with raw.

## 7. Load generator

Use k6. Keep scripts in `benchmarks/k6/`.

### Warmup

30 seconds at 50% of the target rate. Warmup results are excluded.

### Fixed-load run

Determine the target rate with a calibration ramp on `elysia-raw`:

1. Run `ramp.js` from 10 to 2,000 req/s over 5 minutes.
2. Find the highest rate where p95 ≤ 200 ms and error rate < 1%.
3. Call that `R`.
4. Use `0.6 * R` for all fixed-load runs. Cap writes at 200 req/s.

Fixed-load run:

- Duration: 120 seconds.
- Three runs per app.
- Two-minute cooldown between runs.
- Randomize app order.
- Reset DB and Redis before each write warmup and each write run with
  `benchmarks/seed/reset.sh`. The script must be executable and must restore
  stock, clear benchmark orders, and flush the product cache.

### Saturation run

Optional but recommended: ramp until p95 > 500 ms or errors > 5%. Report the max
sustainable RPS. One run per app; label it as exploratory.

### k6 read example

```js
import http from 'k6/http';
import { check } from 'k6';

const BASE = __ENV.BASE_URL;
const RATE = Number(__ENV.RATE || 300);
const DURATION = __ENV.DURATION || '120s';

export const options = {
  scenarios: {
    reads: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 100,
      maxVUs: 1000,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<200'],
  },
};

export default function () {
  const res = http.get(`${BASE}/products?category_id=1&page=1&limit=20&sort=id`);
  check(res, {
    'status is 200': (r) => r.status === 200,
    'has 20 products': (r) => r.json('data').length === 20,
  });
}
```

### k6 write example

```js
import http from 'k6/http';
import { check } from 'k6';
import { uuidv4 } from './utils.js';

const BASE = __ENV.BASE_URL;
const RATE = Number(__ENV.RATE || 100);
const DURATION = __ENV.DURATION || '120s';

export const options = {
  scenarios: {
    writes: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 100,
      maxVUs: 1000,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
  },
};

export default function () {
  const productId = (__VU + __ITER) % 100 + 1;
  const body = JSON.stringify({
    items: [{ product_id: productId, quantity: 1, color: 'black' }],
    shipping_address: {
      recipient: 'Benchmark',
      phone: '0800000000',
      street: 'Jl. Benchmark 1',
      city: 'Bandung',
      postal_code: '40123',
      country: 'ID',
    },
  });

  const res = http.post(`${BASE}/orders`, body, {
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': uuidv4(),
      'X-Benchmark-User': '1',
    },
  });

  check(res, {
    'status is 201': (r) => r.status === 201,
  });
}
```

Run:

```bash
k6 run -e BASE_URL=http://localhost:3000/api/v1 -e RATE=300 benchmarks/k6/read.js
k6 run -e BASE_URL=http://localhost:3000/api/v1 -e RATE=100 benchmarks/k6/write.js
```

## 8. Metrics

Collect per run:

| Metric | Source |
|---|---|
| RPS | k6 `http_reqs.rate` |
| p50/p95/p99 | k6 `http_req_duration` |
| Error rate | k6 `http_req_failed.rate` |
| CPU % | `docker stats --no-stream` every 5 s |
| Memory idle/peak | `docker stats` and `/proc` |
| DB connections | MySQL `Threads_connected` |
| Cache hit ratio | Redis `INFO stats` (Track B) |
| Image size | `docker image inspect` |
| Build time | `time docker build` |
| Cold start | time to first successful `/health` |
| Source size | `tokei` or `cloc` |

Do not report a single latency number without p95 and p99.

## 9. Fairness checks

Before publishing, verify:

- [ ] Same number of app workers/processes.
- [ ] Same DB pool size.
- [ ] Same indexes and row counts.
- [ ] Same JSON payload and response shape.
- [ ] Same HTTP keep-alive behavior.
- [ ] Same k6 script and rate.
- [ ] Same Docker CPU/memory limits.
- [ ] No app-specific caching in Track A.
- [ ] No external network calls in the write path.
- [ ] Warmup and cooldown completed.
- [ ] Three measured runs completed.
- [ ] Raw artifacts committed.

## 10. Reporting template

```markdown
## Result: <date> / <commit>

Hardware: ...
Load generator: ...
Dataset: ...
Rate: ... req/s

| App | RPS median | p95 median | p99 median | Error % | CPU % | RSS peak | Image MB |
|---|---:|---:|---:|---:|---:|---:|---:|
| Elysia raw | | | | | | | |
| FastAPI | | | | | | | |
| Axum | | | | | | | |
| Elysia prod warm | | | | | | | |

Notes:
- ...
- ...
```

Also report:

- Max sustainable RPS.
- Cold start.
- Build time.
- Lines of code.
- Known limitations.

## 11. Anti-cheating rules

Forbidden:

- Skipping validation only in one app.
- Returning a hard-coded response without touching the database in the read test.
- Using a different dataset or index.
- Caching in Track A.
- Running the load generator on the same cores without labeling it.
- Reporting only the best run.
- Changing the k6 script between apps.
- Using a release build for one app and a debug build for another.
- Disabling TLS only for one app.

Allowed:

- Framework-idiomatic routing and serialization.
- Framework-idiomatic database drivers.
- Prepared statements in all apps.
- Connection pooling in all apps.
- Compiled release builds for all apps.
- Query result mapping optimized idiomatically, as long as it returns the same
  fields.

## 12. Publishing

- Put results in `benchmarks/results/<timestamp>/`.
- Include `meta.json` with commit SHA, versions, hardware, and commands.
- Update `README.md` only after the artifacts are committed.
- State clearly what was measured and what was not.
- Do not claim production capacity from a single VPS run.
