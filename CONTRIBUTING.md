# Contributing

This repository is built for a solo maintainer, junior developers, and
low-reasoning coding models. The process is intentionally explicit. Read
[`docs/06-JUNIOR-PLAYBOOK.md`](docs/06-JUNIOR-PLAYBOOK.md) first if you are
executing tasks rather than reviewing them.

## Before you start

1. Read the issue acceptance criteria and the linked docs.
2. Confirm the issue is `Ready` and has a milestone, size, and priority.
3. If anything is ambiguous, comment on the issue and stop. Do not guess.
4. Create a branch from `main`.

```bash
git switch main
git pull --ff-only
git switch -c feat/123-short-description
```

Use one of these branch prefixes:

```text
feat/
fix/
chore/
docs/
test/
refactor/
perf/
ci/
bench/
build/
infra/
revert/
```

Include the issue number when possible.

## Local setup

```bash
cp .env.example .env
bun install
docker compose --profile core up -d
bun run db:migrate
bun run db:seed
bun run dev
```

See [`docs/03-LOCAL-DEV.md`](docs/03-LOCAL-DEV.md) for services, ports, test
commands, and troubleshooting. Do not commit `.env`.

## Commit and PR rules

- Conventional Commits:
  ```text
  feat(api): add product price filter
  fix(auth): reject rotated refresh token
  docs(bench): clarify warmup protocol
  ```
- One PR = one logical change = one issue.
- PR title must follow Conventional Commits because it becomes the squash commit.
- Link the issue with `Closes #<number>`.
- CI must pass. The required check is `CI required`.
- Squash merge only. Delete the branch after merge.

## Definition of Done

- Acceptance criteria are satisfied.
- Tests cover the new behavior.
- Docs and OpenAPI are updated when behavior changes.
- No secrets, debug code, commented-out code, or dead code.
- `bun run lint`, `bun run typecheck`, and the relevant tests pass.
- The change is deployable or explicitly does not affect deployment.

## Code conventions

- TypeScript strict mode.
- Follow the existing folder structure and naming.
- Use `snake_case` for API JSON and database columns.
- Money is integer IDR.
- Validate all external input.
- Do not trust client prices, roles, stock, or totals.
- Use the shared error envelope from
  [`docs/07-API-CONTRACT.md`](docs/07-API-CONTRACT.md).
- Add an index when adding a query that filters or sorts on a new column.
- Add an ADR when changing architecture, auth, payments, data model, benchmark
  fairness, or deployment.

## Security

- Never commit secrets or real credentials.
- Never log passwords, tokens, full addresses, or payment payloads.
- Use `MockPaymentProvider` in tests.
- Report vulnerabilities privately according to [`SECURITY.md`](SECURITY.md).

## Benchmark contributions

Every benchmark change must follow [`docs/09-BENCHMARK.md`](docs/09-BENCHMARK.md).
Results without raw artifacts, configuration, and a fairness checklist will be
rejected.

## Questions

Open a discussion or comment on the issue. If the answer changes a contract or
architecture, record it in an ADR before coding.
