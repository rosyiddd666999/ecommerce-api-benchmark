# ADR-0001: Rewrite to Bun + ElysiaJS monorepo

- Status: Accepted
- Date: 2026-12-03
- Deciders: maintainer
- Supersedes: none
- Superseded by: none

## Context

The existing Express 5 + Sequelize application has inconsistent routes, missing
authorization, incorrect stock handling, no idempotency, no benchmark suite, and
no reproducible deployment. Fixing it incrementally would preserve schema and
contract debt while making the portfolio story harder to explain.

The rewrite must remain achievable for a solo developer at 10–20 hours per week
and must produce evidence of engineering judgment, not only a working CRUD app.

## Decision

Rewrite the service as a Bun + TypeScript + ElysiaJS monorepo. Archive the
Express version under the tag `archive/express-v1`, then remove it from `main`.
Use one package manager, one test runner, and one TypeScript configuration.

Target layout:

```text
apps/api-elysia/
benchmarks/api-elysia-raw/
benchmarks/api-fastapi/
benchmarks/api-rust-axum/
benchmarks/shared/
benchmarks/k6/
infra/
docs/
scripts/
```

## Consequences

### Positive

- End-to-end type safety and a single runtime toolchain.
- Easier contract testing and shared fixtures.
- A credible benchmark story with Bun/Elysia as the production app.
- The legacy code remains available in git history without blocking the rewrite.

### Negative

- No incremental data migration; the new service starts with a fresh schema.
- Some ecosystem libraries are less mature than Node equivalents.
- The rewrite is a larger initial effort than patching Express.

### Neutral

- Docker remains the deployment unit.
- MySQL stays the database; Redis, MinIO, and Caddy are added.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Incremental Express refactor | Preserves legacy contract and schema debt; weaker portfolio narrative |
| NestJS | More boilerplate and slower for a solo MVP |
| Fastify | Viable, but Elysia provides the Bun benchmark angle |
| Go or Rust | Strong performance, but slower iteration for one developer |

## References

- `docs/README.md`
- `docs/05-ROADMAP.md`
- `docs/09-BENCHMARK.md`
