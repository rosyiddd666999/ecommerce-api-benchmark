# 06 — Junior Execution Playbook

This document is the literal operating procedure for a junior developer or a
low-reasoning coding model. Follow it in order. Do not skip steps. If a step
cannot be completed, stop and write the blocker in the issue.

## 1. Before you touch code

Read, in this order:

1. The issue you are assigned.
2. [`07-API-CONTRACT.md`](./07-API-CONTRACT.md) for the endpoint behavior.
3. [`08-DATA-MODEL.md`](./08-DATA-MODEL.md) for tables and constraints.
4. [`03-LOCAL-DEV.md`](./03-LOCAL-DEV.md) for commands.
5. [`01-WORKFLOW.md`](./01-WORKFLOW.md) for branch and commit rules.

Then write a short comment on the issue:

```text
Plan:
- Files to change:
- Tests to add:
- Commands to run:
- Risks:
```

If you cannot fill this in, the issue is not `Ready`. Ask for clarification and
label it `status/needs-info`.

## 2. The loop

```text
issue → branch → failing test → code → local checks → commit → push
      → PR → CI → fix → squash merge → delete branch → verify → close issue
```

Do not start at "code". Always start at the issue and the failing test.

## 3. Step-by-step

### Step 1 — Sync main

```bash
git switch main
git pull --ff-only origin main
```

Expected: `Already up to date` or a fast-forward update. If it fails, stop and
resolve the local state before continuing.

### Step 2 — Read the issue

```bash
gh issue view <number>
```

Extract and write down:

- Acceptance criteria.
- Test plan.
- Dependencies.
- Out-of-scope items.
- Milestone and labels.

### Step 3 — Create a branch

Use the issue number and a short description:

```bash
git switch -c feat/<number>-<short-description>
```

Examples:

```bash
git switch -c feat/42-refresh-token-rotation
git switch -c fix/57-stock-oversell
git switch -c infra/61-compose-core-profile
```

Never work directly on `main`.

### Step 4 — Write the failing test first

Before implementation, add a test that describes the expected behavior. Run it
and confirm it fails for the right reason.

```bash
bun run test:unit -- <test-file>
# or
bun run test:integration -- <test-file>
```

If the test passes before the change, either the behavior already exists or the
test is wrong. Investigate.

### Step 5 — Implement the smallest change

Rules:

- Change only what the issue requires.
- Do not refactor unrelated code.
- Do not rename files unless the issue requires it.
- Do not add a dependency without checking the existing stack.
- Use the existing error envelope, logger, config, and validation patterns.
- Do not add comments unless the logic is genuinely non-obvious. Prefer clear
  names and small functions.

### Step 6 — Run local checks

Run all of these from the repository root:

```bash
bun run lint
bun run typecheck
bun run test:unit
bun run test:integration
```

If the change affects Docker or deployment:

```bash
docker build -f apps/api-elysia/Dockerfile -t local-test .
```

If a check fails:

1. Read the error.
2. Fix the root cause.
3. Re-run the same command.
4. Do not skip, disable, or weaken the check.

### Step 7 — Review your own diff

```bash
git status
git diff
git diff --stat
```

Check for:

- Unrelated changes.
- Debug logs.
- Commented-out code.
- Secrets, tokens, passwords, `.env` files.
- Missing tests.
- Missing documentation updates.
- Accidental formatting of unrelated files.

### Step 8 — Commit

Use Conventional Commits. Keep commits small and meaningful.

```bash
git add <specific-files>
git commit -m "feat(auth): add refresh token rotation"
```

Do not use `git add .` unless you have reviewed every file. Do not commit
`node_modules`, coverage, build output, or `.env`.

### Step 9 — Push and open a draft PR

```bash
git push -u origin HEAD
gh pr create --draft --fill --base main
```

Edit the PR description to include:

- `Closes #<issue>`
- What changed and why.
- How it was tested.
- Risk and rollback.
- Checklist from the PR template.

### Step 10 — Watch CI

```bash
gh pr checks --watch
```

If a check fails:

1. Open the failing job log.
2. Reproduce the command locally.
3. Fix the cause.
4. Commit and push.
5. Do not merge a red PR.

### Step 11 — Self-review

Open the PR "Files changed" view. Read every line. Ask:

- Does this satisfy every acceptance criterion?
- Is the error path handled?
- Is the input validated?
- Is authorization checked?
- Is there a test for the failure case?
- Could this break an existing endpoint?
- Is the rollback plan realistic?

### Step 12 — Mark ready and merge

```bash
gh pr ready
gh pr merge --squash --delete-branch
```

Only merge when:

- `CI required` is green.
- All acceptance criteria are met.
- The PR description is complete.
- No unresolved review comments.

### Step 13 — Verify after merge

```bash
git switch main
git pull --ff-only origin main
git log --oneline -5
```

If the change is deployable, watch the Deploy workflow and verify:

```bash
curl -fsS https://<domain>/health
curl -fsS https://<domain>/ready
```

### Step 14 — Close the issue and update the board

GitHub closes the issue automatically if the PR used `Closes #N`. Verify:

```bash
gh issue view <number>
```

Move the project item to `Done`. Write a short note if the implementation
differed from the plan.

## 4. Stop conditions

Stop and ask for help if any of these happen:

- The issue has no acceptance criteria.
- The contract is ambiguous.
- You need a new dependency and the issue does not mention it.
- You need to change the database schema and the issue does not include a
  migration plan.
- You need to change auth, payments, benchmark fairness, or deployment.
- Tests fail for reasons you do not understand after 30 minutes.
- CI fails and the log is not understandable.
- You are about to disable a test, lint rule, or type check.
- You are about to commit a secret.
- You are about to run `docker compose down -v` on a shared or production host.

When stopping:

1. Commit any safe work in progress on your branch.
2. Open a draft PR if there is code.
3. Comment on the issue with the exact error and what you tried.
4. Add `status/blocked` or `status/needs-info`.
5. Do not guess.

## 5. Code conventions

### TypeScript

- Strict mode is required.
- Avoid `any`. Use `unknown` and narrow it.
- Prefer `type` for data shapes and `interface` for contracts when appropriate.
- Do not use non-null assertion `!` unless the invariant is documented and
  tested.
- Keep functions small and pure when possible.
- Put business logic in services, not route handlers.
- Validate all input at the boundary with the project's schema library.

### Errors

Use the project error envelope:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "request_id": "req_123",
    "details": []
  }
}
```

Rules:

- Never return raw database errors or stack traces to clients.
- Do not leak whether an email exists on login failure.
- Log the internal error with context; return a stable public code.
- Use the correct HTTP status: 400 validation, 401 auth, 403 permission,
  404 missing, 409 conflict, 422 semantic validation, 429 rate limit,
  500 unexpected.

### Logging

- Use Pino.
- Include `request_id`, `method`, `path`, `status`, `duration_ms`, `user_id` when
  available.
- Never log passwords, tokens, cookies, Authorization headers, Stripe secrets,
  or full card data.
- Redact sensitive fields at the logger configuration level.

### Database

- Use Drizzle, not raw string-concatenated SQL.
- Every schema change has a committed migration.
- Every query that filters or sorts has an index considered.
- Use transactions for multi-row invariants.
- Use `SELECT ... FOR UPDATE` for stock changes.
- Do not edit applied migrations.

### Tests

- Unit tests do not use MySQL, Redis, or MinIO.
- Integration tests use the test database and real containers.
- Each test is independent and can run in any order.
- Use factories/fixtures, not copy-pasted object literals.
- Test the failure path, not only the happy path.

## 6. Good and bad examples

### Commit messages

Good:

```text
feat(auth): add refresh token rotation
fix(orders): lock product rows before stock decrement
test(payments): cover duplicate Stripe webhook
docs(api): document coupon validation errors
```

Bad:

```text
update
fix bug
wip
changes
final
```

### PR titles

Good:

```text
feat(orders): add atomic stock reservation at checkout
fix(media): reject presigned uploads with invalid content type
```

Bad:

```text
Orders
Fix
WIP
```

### Acceptance criteria

Good:

```text
- [ ] POST /api/v1/orders returns 201 with order_id
- [ ] Stock is decremented exactly once
- [ ] Duplicate Idempotency-Key returns the same order_id
- [ ] Insufficient stock returns 409 with code INSUFFICIENT_STOCK
- [ ] 100 parallel requests never produce negative stock
```

Bad:

```text
- Make checkout work
- Add tests
```

## 7. PR description template

```text
## Linked issue
Closes #<number>

## What changed
...

## Why
...

## How tested
- [ ] `bun run lint`
- [ ] `bun run typecheck`
- [ ] `bun run test:unit`
- [ ] `bun run test:integration`
- [ ] Manual: ...

## Risk and rollback
...

## Checklist
- [ ] Acceptance criteria met
- [ ] Tests added/updated
- [ ] Docs updated
- [ ] No secrets or debug code
- [ ] Benchmark impact considered
```

## 8. Using AI coding tools safely

If you use an AI model:

1. Never paste secrets, tokens, `.env` contents, or customer data.
2. Ask for a plan first, then code.
3. Apply changes in small chunks.
4. Run the tests yourself. Do not trust "it should work".
5. Check every generated import and dependency against the existing project.
6. Do not let the model change tests to match broken code.
7. Do not let the model add a new framework or library without an ADR.
8. Review the diff line by line before committing.

A low-reasoning model must follow this playbook literally. If it cannot, stop
and ask for a human review.

## 9. Daily checklist

- [ ] I know which issue I am working on.
- [ ] My branch is based on latest `main`.
- [ ] I have a failing test or a clear manual reproduction.
- [ ] I ran lint, typecheck, and tests.
- [ ] I reviewed my diff for secrets and unrelated changes.
- [ ] My commit message follows Conventional Commits.
- [ ] My PR links the issue and has a test plan.
- [ ] CI is green before merge.
- [ ] I updated the project board.

## 10. Weekly checklist

- [ ] All merged work is deployed or explicitly not deployable.
- [ ] No open PR is older than 5 working days.
- [ ] No issue is `In Progress` without a branch.
- [ ] Blockers are documented.
- [ ] The milestone gate is still achievable.
- [ ] Documentation matches the code.
