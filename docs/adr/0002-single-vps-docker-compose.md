# ADR-0002: Single VPS with Docker Compose and Caddy

- Status: Accepted
- Date: 2026-12-03
- Deciders: maintainer
- Supersedes: none
- Superseded by: none

## Context

The service is a portfolio project with low, spiky traffic. A Kubernetes cluster
or managed platform would add cost and operational surface without proving
anything useful. The deployment must still be reproducible, recoverable, and
secure enough for a real Stripe integration in test mode.

## Decision

Deploy to a single 4 vCPU / 8 GB / 80 GB VPS using Docker Compose and Caddy.
Caddy terminates TLS and reverse-proxies the API. MySQL, Redis, and MinIO run as
containers with named volumes. Images are built in CI and pulled by immutable
`sha-<short>` tags. Deploys run through a script that backs up the database,
migrates, starts services, and verifies readiness with rollback on failure.

## Consequences

### Positive

- Low monthly cost and a small, understandable surface.
- Easy local reproduction with the same Compose services.
- Automatic TLS through Caddy.
- Immutable image tags make rollback deterministic.

### Negative

- Single point of failure; no high availability.
- Vertical scaling only.
- Backups and uptime depend on one host.
- Docker on a single host is not a hardened multi-tenant platform.

### Neutral

- A self-hosted benchmark runner is not placed on this host for production.
- The architecture can later move to a managed database or container platform
  without changing the application contract.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Kubernetes | Too expensive and complex for v1 |
| Managed PaaS | Less control over benchmark and infra cost |
| Bare-metal services | Harder to reproduce and roll back |
| Multiple VPS | Unnecessary cost and complexity at this scale |

## References

- `docs/04-CI-CD.md`
- `docs/10-RUNBOOK.md`
- `infra/docker-compose.prod.yml`
