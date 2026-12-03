# ADR-0004: Two-track benchmark methodology

- Status: Accepted
- Date: 2026-12-03
- Deciders: maintainer
- Supersedes: none
- Superseded by: none

## Context

A raw framework benchmark can make Elysia look fast while hiding the cost of
production features. A production-only benchmark cannot fairly compare languages
because the applications would diverge. The project needs both a fair comparison
and an honest production-overhead number.

## Decision

Run two tracks:

- Track A: Elysia raw vs FastAPI/Granian vs Axum/Tokio with identical endpoints,
  dataset, pool size, worker count, and no auth, rate limiting, tracing, access
  logs, or cache.
- Track B: Elysia raw vs the real Elysia production app with auth, validation,
  rate limiting, idempotency, transactions, Redis cache, metrics, and structured
  logs.

Benchmark apps run one at a time. Use a separate load generator when possible.
Report median, min/max, p95/p99, error rate, CPU, memory, image size, build time,
and source size. Publish raw artifacts and configuration.

## Consequences

### Positive

- Clear separation between framework cost and production cost.
- Harder to accidentally publish misleading numbers.
- The benchmark itself becomes a reusable engineering asset.

### Negative

- More implementation and documentation work.
- Track A requires benchmark-only profiles in three apps.
- Results are still specific to one host and dataset.

### Neutral

- The benchmark is not a claim about all production workloads.
- Performance results are manually published, not a CI gate.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Raw benchmark only | Hides production overhead |
| Production benchmark only | Unfair across languages |
| Third-party benchmark | Not reproducible for this codebase |
| Benchmark in CI | GitHub runners are noisy and expensive |

## References

- `docs/09-BENCHMARK.md`
- `docs/05-ROADMAP.md` (M7)
