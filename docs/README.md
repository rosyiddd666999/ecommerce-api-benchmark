# Engineering Handbook

This directory is the operating manual for `ecommerce-api-benchmark`.
It is written for a solo developer, a junior developer, or a low-reasoning coding
model that needs explicit instructions.

The source PRD is [`../prd-niche-ecommerce-elysia-benchmark.md`](../prd-niche-ecommerce-elysia-benchmark.md).
If a document here conflicts with the PRD, this handbook wins for execution
details. If a decision changes, record it in [`11-DECISIONS.md`](./11-DECISIONS.md)
or a new ADR before changing the implementation.

## Current repository state

- The legacy Express 5 + Sequelize code has been archived at tag
  `archive/express-v1` and removed from `main`.
- The target is a Bun + TypeScript + ElysiaJS monorepo.
- M0 contract, docs, and CI/CD scaffolding are in place; M1 creates the
  monorepo workspace, local Compose stack, and Drizzle schema.
- CI jobs skip safely until the target application directories are created.

## Read in this order

| Order | Document | Why |
|---:|---|---|
| 1 | [`06-JUNIOR-PLAYBOOK.md`](./06-JUNIOR-PLAYBOOK.md) | Exact day-to-day loop: issue → branch → code → test → PR → merge |
| 2 | [`01-WORKFLOW.md`](./01-WORKFLOW.md) | Branch, commit, PR, merge, release, and hotfix rules |
| 3 | [`02-ISSUES.md`](./02-ISSUES.md) | Milestones, labels, templates, project board, definition of ready/done |
| 4 | [`03-LOCAL-DEV.md`](./03-LOCAL-DEV.md) | Local setup, services, scripts, database, testing, troubleshooting |
| 5 | [`04-CI-CD.md`](./04-CI-CD.md) | GitHub Actions, required checks, deployment, rollback, secrets |
| 6 | [`05-ROADMAP.md`](./05-ROADMAP.md) | M0–M8 scope, estimates, dependencies, exit gates |
| 7 | [`07-API-CONTRACT.md`](./07-API-CONTRACT.md) | Endpoint contract, envelopes, auth, errors, pagination |
| 8 | [`08-DATA-MODEL.md`](./08-DATA-MODEL.md) | Tables, columns, indexes, enums, migrations, seed rules |
| 9 | [`09-BENCHMARK.md`](./09-BENCHMARK.md) | Fair benchmark protocol, dataset, k6, metrics, artifacts |
| 10 | [`10-RUNBOOK.md`](./10-RUNBOOK.md) | VPS setup, deploy, backup, restore, incident response |
| 11 | [`11-DECISIONS.md`](./11-DECISIONS.md) | Locked decisions, assumptions, ADR index, change control |
| 12 | [`12-ARTICLE.md`](./12-ARTICLE.md) | Engineering article (Bahasa Indonesia): architecture, M7 benchmark results & limits |

Architecture Decision Records live in [`adr/`](./adr/).

## Non-negotiable rules

1. `main` is always deployable. No direct commits to `main`.
2. Every change starts from an issue with acceptance criteria.
3. Every PR must link an issue with `Closes #<number>`.
4. CI must be green before merge. Required check: `CI required`.
5. Use Conventional Commits and squash merge. One PR = one logical change.
6. Never commit secrets, real credentials, `.env` files, tokens, or private keys.
7. Never bypass CI, branch protection, or a failing health check.
8. Never run performance benchmarks on GitHub-hosted runners.
9. Never run a self-hosted runner on untrusted pull requests from forks.
10. If a decision is unclear, stop and write the question in the issue. Do not guess.

## Target monorepo layout

```text
ecommerce-api-benchmark/
├── apps/
│   └── api-elysia/              # Production API (Bun + ElysiaJS + Drizzle)
├── benchmarks/
│   ├── api-elysia-raw/          # Elysia comparator (Track A, 3 endpoints)
│   ├── api-fastapi/             # FastAPI comparator (3 endpoints)
│   ├── api-rust-axum/           # Axum comparator (3 endpoints)
│   ├── shared/                  # Shared fixtures and contract tests
│   ├── k6/                      # Load-test scripts and runner
│   ├── seed/                    # Deterministic benchmark dataset
│   └── results/                 # Published raw benchmark artifacts
├── infra/
│   ├── prometheus/
│   ├── grafana/
│   ├── mysql/
│   ├── scripts/
│   ├── Caddyfile
│   └── docker-compose.prod.yml
├── docs/
├── scripts/
├── docker-compose.yml           # Local development
├── docker-compose.prod.yml      # Optional root convenience copy
├── .bun-version
├── .env.example
├── package.json                 # Bun workspace root
└── bun.lock
```

The authoritative production compose file is [`../infra/docker-compose.prod.yml`](../infra/docker-compose.prod.yml).
The root `docker-compose.yml` is for local development and will be created in M1.

## Quick command reference

These commands are the target contract. They become real in M0/M1.

```bash
bun install --frozen-lockfile
bun run lint
bun run typecheck
bun run test:unit
bun run test:integration
bun run db:migrate
bun run db:seed
bun run dev
```

## Glossary

| Term | Meaning |
|---|---|
| M0–M8 | Execution milestones defined in [`05-ROADMAP.md`](./05-ROADMAP.md) |
| Track A | Raw benchmark: fair comparison of Elysia, FastAPI, and Axum |
| Track B | Production-overhead benchmark: Elysia raw vs Elysia with production features |
| DoR | Definition of Ready, criteria before an issue can be started |
| DoD | Definition of Done, criteria before an issue can be closed |
| ADR | Architecture Decision Record |
| GHCR | GitHub Container Registry |
| Prerendered | A plan or file generated before implementation, not runtime output |
| Readiness | `/ready` checks DB, Redis, and MinIO; `/health` is liveness only |

## When in doubt

1. Re-read the issue acceptance criteria.
2. Re-read the relevant section of this handbook.
3. Reproduce the problem locally.
4. If still unclear, write a comment on the issue describing the blocker and
   label it `status/blocked`. Do not silently change scope.
