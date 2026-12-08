# Benchmark Summary — 2026-12-08 (5742daa)

- **Topology:** `co-located` (8 vCPU `AMD Ryzen 3 7320U with Radeon Graphics`, 7.0 GiB RAM, Docker version 29.8.2, build 7fc2dff)
- **Container Limits:** App `2 CPU / 1g`, MySQL 8.4 `1.5 CPU / 2g` (`innodb_buffer_pool_size=512M`, `max_connections=100`), Redis `0.25 CPU / 256m`, k6 `1 CPU`
- **Protocol:** `3 × 60s` measured runs per scenario, `20s` warmup (excluded), `20s` cooldown, shuffled app order per scenario (seed `1409082569`)
- **Calibrated Rates:** Health `1694 req/s`, Read `855 req/s`, Write / Hot `200 req/s`

### Product List Read (855 req/s)

| App | Track | RPS median (min–max) | p50 | p95 | p99 | Error % | CPU % | Peak RAM | Image MB | Cold Start | LoC |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `rust-axum` | A | 854.98 (854.98–855.00) | 0.73ms | 0.99ms | 21.93ms | 0.00% | 36.6% | 7.9 MB | 134.0 MB | 963 ms | 1,239 |
| `elysia-raw` | A | 855.00 (854.99–855.00) | 0.78ms | 1.08ms | 14.81ms | 0.00% | 34.4% | 38.0 MB | 412.8 MB | 1065 ms | 938 |
| `fastapi` | A | 335.33 (333.26–336.32) | 2.15s | 10.74s | 60.00s | 0.04% | 104.8% | 158.6 MB | 299.6 MB | 2002 ms | 836 |
| `elysia-prod-warm` | B | 854.99 (854.99–855.00) | 0.85ms | 2.18ms | 75.70ms | 0.00% | 66.3% | 104.1 MB | 413.6 MB | 1375 ms | 13,547 |
| `elysia-prod-cold` | B | 854.99 (854.13–854.99) | 0.86ms | 2.20ms | 74.09ms | 0.00% | 67.5% | 123.1 MB | 413.6 MB | 1362 ms | 13,547 |

### Distributed Order Checkout (200 req/s)

| App | Track | RPS median (min–max) | p50 | p95 | p99 | Error % | CPU % | Peak RAM | Image MB | Cold Start | LoC |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `rust-axum` | A | 200.00 (200.00–200.00) | 4.44ms | 7.36ms | 62.68ms | 0.00% | 19.8% | 9.7 MB | 134.0 MB | 963 ms | 1,239 |
| `elysia-raw` | A | 200.00 (200.00–200.00) | 4.12ms | 5.77ms | 61.40ms | 0.00% | 22.0% | 39.1 MB | 412.8 MB | 1065 ms | 938 |
| `fastapi` | A | 179.73 (179.29–179.85) | 1.52s | 5.62s | 14.68s | 0.00% | 123.5% | 132.0 MB | 299.6 MB | 2002 ms | 836 |
| `elysia-prod-warm` | B | 199.98 (199.98–199.98) | 10.67ms | 23.70ms | 112.67ms | 0.00% | 72.2% | 126.9 MB | 413.6 MB | 1375 ms | 13,547 |

### Hot-Row Contention Order Checkout (200 req/s, product_id=1)

| App | Track | RPS median (min–max) | p50 | p95 | p99 | Error % | CPU % | Peak RAM | Image MB | Cold Start | LoC |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `rust-axum` | A | 200.00 (200.00–200.00) | 4.46ms | 8.80ms | 60.60ms | 0.00% | 20.1% | 10.7 MB | 134.0 MB | 963 ms | 1,239 |
| `elysia-raw` | A | 200.00 (200.00–200.00) | 4.12ms | 8.66ms | 61.90ms | 0.00% | 22.3% | 39.6 MB | 412.8 MB | 1065 ms | 938 |
| `fastapi` | A | 99.29 (97.33–101.09) | 7.33s | 9.02s | 60.00s | 0.07% | 68.9% | 172.8 MB | 299.6 MB | 2002 ms | 836 |
| `elysia-prod-warm` | B | 168.88 (168.66–169.42) | 3.83s | 5.91s | 6.03s | 0.00% | 77.6% | 155.7 MB | 413.6 MB | 1375 ms | 13,547 |

### Framework /health Baseline (1694 req/s)

| App | Track | RPS median (min–max) | p50 | p95 | p99 | Error % | CPU % | Peak RAM | Image MB | Cold Start | LoC |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `rust-axum` | A | 1694.00 (1693.37–1694.01) | 0.21ms | 0.38ms | 8.13ms | 0.00% | 13.6% | 8.5 MB | 134.0 MB | 963 ms | 1,239 |
| `elysia-raw` | A | 1621.53 (1615.89–1626.74) | 0.40ms | 7.54ms | 202.61ms | 0.00% | 16.1% | 22.9 MB | 412.8 MB | 1065 ms | 938 |
| `fastapi` | A | 1693.99 (1693.97–1693.99) | 0.46ms | 0.86ms | 7.88ms | 0.00% | 66.7% | 86.7 MB | 299.6 MB | 2002 ms | 836 |
| `elysia-prod-warm` | B | 1693.84 (1693.50–1693.99) | 0.34ms | 0.79ms | 13.57ms | 0.00% | 49.7% | 93.5 MB | 413.6 MB | 1375 ms | 13,547 |

