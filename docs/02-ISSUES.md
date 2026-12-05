# 02 — Issue, Milestone, and Project Management

Issues are the unit of work. A branch and a PR exist to close one issue.
Milestones group issues into executable stages. The GitHub Project board makes
progress visible to you, to a junior collaborator, and to recruiters.

## 1. Milestones

Use these milestone titles exactly. They match the roadmap.

| Milestone | Scope | Target weeks |
|---|---|---:|
| `M0 Contract & reset` | API contract, ERD, benchmark protocol, ADRs, repo reset | 1–2 |
| `M1 Infra & schema` | Monorepo skeleton, Docker Compose, Drizzle schema, seed | 3–4 |
| `M2 Auth & platform` | Config, errors, logging, rate limit, JWT, RBAC, OpenAPI | 5–7 |
| `M3 Catalog & media` | Products, categories, cache, MinIO presigned upload | 8–10 |
| `M4 Commerce core` | Cart, coupons, checkout, Stripe, webhook idempotency, outbox | 11–14 |
| `M5 Async & observability` | BullMQ, cron, email, Pino, metrics, basic Grafana | 15–16 |
| `M6 Test & CI` | Unit/integration/contract tests, coverage, GitHub Actions | 17–18 |
| `M7 Benchmark` | FastAPI, Axum, shared contract, k6, results, analysis | 19–22 |
| `M8 Docs & deploy` | README, article draft, VPS, Caddy, backup, release | 23–24 |

Rules:

- Every issue has exactly one milestone.
- Aim for 3–7 issues per milestone. If a milestone grows beyond 10 issues, split
  it.
- An issue must fit in at most 2 working days. If it is larger, split it.
- Do not create a milestone for a release version. Release tags (`v0.1.0`,
  `v1.0.0`) are separate from execution milestones.

## 2. Labels

Create labels with `scripts/bootstrap-github.sh` or manually. The exact names
below are used by issue templates and automation.

```bash
# Labels and milestones only (safe before CI is on main)
./scripts/bootstrap-github.sh

# Also enable Issues, Projects, Discussions, squash-only merges, and auto-delete
APPLY_REPO_SETTINGS=true ./scripts/bootstrap-github.sh

# Apply the main ruleset after CI is on main and has run once
APPLY_REPO_SETTINGS=true APPLY_BRANCH_PROTECTION=true ./scripts/bootstrap-github.sh
```

The script is idempotent. It does not create the GitHub Project or repository
security settings; those require repository admin or project scope.

### Type

| Label | Meaning |
|---|---|
| `type/feat` | New capability |
| `type/fix` | Bug fix |
| `type/chore` | Maintenance, dependencies, cleanup |
| `type/docs` | Documentation |
| `type/test` | Tests only |
| `type/bench` | Benchmark implementation or results |
| `type/security` | Security fix or hardening |

### Area

| Label | Meaning |
|---|---|
| `area/api` | HTTP handlers, routing, validation |
| `area/auth` | Authentication, sessions, RBAC |
| `area/catalog` | Products, categories, media |
| `area/orders` | Cart, checkout, payments, stock |
| `area/infra` | Docker, Compose, server, Caddy |
| `area/bench` | Benchmark apps, k6, results |
| `area/ci` | GitHub Actions, tooling, release |
| `area/docs` | Documentation and ADRs |

### Priority

| Label | Meaning |
|---|---|
| `priority/p0` | Blocks the milestone or production; do first |
| `priority/p1` | Required for the milestone |
| `priority/p2` | Nice to have; can be deferred |

### Size

| Label | Meaning |
|---|---|
| `size/s` | Up to 2 hours |
| `size/m` | Up to 1 working day (6–8 hours) |
| `size/l` | Up to 2 working days |

If an issue is larger than `size/l`, split it.

### Status

| Label | Meaning |
|---|---|
| `status/blocked` | Cannot proceed; blocker must be written in the issue |
| `status/needs-info` | Missing information; do not start |

## 3. Issue templates

The repository contains these templates in `.github/ISSUE_TEMPLATE/`:

| Template | Use when |
|---|---|
| `bug.yml` | Something is broken or behaves differently from the contract |
| `feature.yml` | New user-visible capability |
| `task.yml` | Engineering task, chore, infrastructure, refactor, docs |
| `benchmark.yml` | Benchmark run, comparison, or result publication |

Do not open blank issues. The template forces acceptance criteria and a test
plan, which is the minimum needed for a low-reasoning executor.

## 4. Atomic issue rules

A good issue has:

1. A clear title in imperative form.
2. Context: why the change is needed.
3. Scope: what is included and what is explicitly not included.
4. Acceptance criteria as checkboxes that can be verified.
5. Test plan with exact commands or manual steps.
6. Dependencies and blockers.
7. A size label and a milestone.
8. Links to relevant docs, PRD sections, or ADRs.

Bad issue:

```text
Implement products
```

Good issue:

```text
M3-03 Add GET /api/v1/products with pagination and Redis cache-aside

Acceptance criteria:
- [ ] GET /api/v1/products?category_id=1&page=1&limit=20 returns 200
- [ ] Response envelope matches docs/07-API-CONTRACT.md
- [ ] Query uses index idx_products_category_active_id
- [ ] Second identical request is served from Redis
- [ ] Product update invalidates the list cache
- [ ] Unit test for cache key and invalidation
- [ ] Integration test against MySQL + Redis
- [ ] OpenAPI schema updated
```

## 5. Definition of Ready (DoR)

An issue can move to `Ready` only when:

- Acceptance criteria are explicit and testable.
- Dependencies are merged or linked.
- The relevant contract/data model is documented.
- The size is estimated as S, M, or L.
- The test plan is written.
- No unresolved product or architecture question remains.

If any item is missing, keep it in `Backlog` or label it `status/needs-info`.

## 6. Definition of Done (DoD)

An issue can be closed only when:

- Code is merged to `main` through a PR.
- CI is green, including the required `CI required` check.
- Tests cover the new behavior at the right level.
- Documentation is updated when behavior, commands, or contracts change.
- No secrets, debug code, or commented-out code remain.
- Error handling and logging follow the project conventions.
- The change is deployable or explicitly does not affect deployment.
- The PR says `Closes #<issue>` and GitHub closed the issue automatically.
- The project board item moved to `Done`.

## 7. GitHub Project board

Create one Project v2 named `niche-ecommerce-rest-api`.

### Fields

| Field | Type | Values |
|---|---|---|
| Status | Single select | Backlog, Ready, In Progress, In Review, Done |
| Milestone | Single select | M0, M1, ..., M8 |
| Area | Single select | API, Auth, Catalog, Orders, Infra, Bench, CI, Docs |
| Size | Single select | S, M, L |
| Priority | Single select | P0, P1, P2 |

### Views

1. **Board** — group by Status. Default working view.
2. **Table** — all issues, sorted by milestone and priority.
3. **Roadmap** — group by Milestone.
4. **Benchmark** — filter `area/bench`, used during M7.

### Automation

Enable built-in workflows:

- Item added to project → Status = Backlog.
- Issue closed → Status = Done.
- Pull request linked → Status = In Review.
- Pull request merged → Status = Done.

Do not spend time building custom automation before the first issue exists.

## 8. Creating issues from the CLI

Use the templates in the GitHub UI when possible. For fast batch creation:

```bash
gh issue create \
  --title "M1-01 Create Bun workspace and monorepo skeleton" \
  --body-file /tmp/issue.md \
  --label "type/chore,area/infra,size/m,priority/p0" \
  --milestone "M1 Infra & schema"
```

Link the issue to the project:

```bash
gh project item-add <PROJECT_NUMBER> --owner <OWNER> --url <ISSUE_URL>
```

## 9. Linking PRs to issues

In the PR description, use one of:

```text
Closes #42
Fixes #42
Resolves #42
```

Only use `Closes` when the PR fully satisfies the issue. If it is partial, use
`Refs #42` and keep the issue open.

One PR should close one issue. If a PR must close two, the issues are probably
not atomic.

## 10. Weekly planning

Monday:

1. Open the project board.
2. Pick the highest-priority `Ready` issues for the week.
3. Confirm each issue is still `Ready`.
4. Move selected items to `In Progress`.
5. Create branches.

Wednesday:

1. Check blocked items.
2. Review CI failures.
3. If scope is slipping, reduce scope, not quality.

Friday:

1. Close completed issues.
2. Update the roadmap if a milestone gate is at risk.
3. Write a short weekly note under `docs/weekly/` if the milestone is complex.
4. Move the next items to `Ready`.

## 11. Bug triage

When a bug is found:

1. Open a `bug.yml` issue immediately, even if you plan to fix it now.
2. Include the exact request, response, logs, and environment.
3. Add a failing regression test in the fix PR.
4. If the bug is in production, label `priority/p0`, deploy the smallest safe
   fix, and write an incident note in `docs/10-RUNBOOK.md` or a dedicated
   incident file.

## 12. Scope change control

If implementation reveals that the issue needs more work:

1. Stop.
2. Comment on the issue with the new information.
3. Decide: reduce scope, split into a new issue, or update the milestone.
4. If the change affects architecture, auth, payments, data model, benchmark
   fairness, or deployment, write an ADR before coding.

Do not silently expand scope. That is how solo projects lose months.
