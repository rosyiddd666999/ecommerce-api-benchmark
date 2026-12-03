# ADR-0005: Observability scope for v1

- Status: Accepted
- Date: 2026-12-03
- Deciders: maintainer
- Supersedes: none
- Superseded by: none

## Context

The legacy app has basic console logs, no metrics, no request IDs, and no
operational dashboards. Full OpenTelemetry with a tracing backend is valuable but
adds cost, infrastructure, and configuration that is not necessary to prove the
v1 workload.

## Decision

Use:

- Pino structured JSON logs with request ID, method, path, status, and latency.
- Prometheus metrics exposed at `/metrics`.
- A basic Grafana dashboard for request rate, errors, p95 latency, process CPU,
  memory, and database connections.
- Docker and host metrics from the Docker daemon or node exporter.

Defer OpenTelemetry tracing and Tempo to v1.1. Do not add a tracing SDK in v1.

## Consequences

### Positive

- Enough visibility to debug most incidents.
- Low cost and simple local setup.
- Logs and metrics are portable to a later tracing setup.

### Negative

- No distributed trace across API, worker, and database.
- Debugging cross-service latency is harder.
- A future OTel migration will require instrumentation changes.

### Neutral

- `/metrics` must not be public without authentication or network restriction.
- Log retention is handled by the runtime, not MySQL.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| OTel + Tempo in v1 | Extra services and cost for a single-host app |
| Managed APM | Recurring cost and vendor lock-in |
| Logs only | Insufficient for latency and error-rate alerts |
| Metrics only | Hard to debug individual requests |

## References

- `docs/03-LOCAL-DEV.md`
- `docs/04-CI-CD.md`
- `docs/10-RUNBOOK.md`
