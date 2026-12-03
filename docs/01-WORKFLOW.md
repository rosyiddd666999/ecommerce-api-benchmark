# 01 — Git and Pull Request Workflow

This repository uses **trunk-based development with short-lived branches**.
There is no long-lived `develop`, `staging`, or `release` branch. `main` is the
only integration branch and must always be deployable.

## 1. Branch model

```text
main (protected, deployable)
  │
  ├── feat/m2-refresh-token        1–5 days
  ├── fix/m4-stock-oversell        1–2 days
  ├── infra/m1-compose             1–3 days
  ├── bench/m7-k6-read             1–5 days
  ├── docs/m0-api-contract         1–2 days
  └── ci/m6-integration-tests      1–2 days
```

Rules:

1. Always create a branch from the latest `main`.
2. Keep a branch alive for no more than 5 working days. Split the work if it
   grows beyond that.
3. Rebase on `main` daily. Do not merge `main` into a feature branch.
4. One branch must serve one issue and one logical change.
5. Delete the branch after merge. GitHub is configured to delete it
   automatically.
6. Never force-push `main`. Force-push is allowed only on your own feature
   branch before review, and never after someone has reviewed it.

## 2. Branch naming

Format:

```text
<type>/<milestone-or-issue>-<short-kebab-description>
```

Allowed types:

| Type | Use for | Example |
|---|---|---|
| `feat` | New user-visible capability | `feat/m2-refresh-token` |
| `fix` | Bug fix | `fix/m4-stock-oversell` |
| `chore` | Maintenance, dependencies, cleanup | `chore/m1-upgrade-bun` |
| `docs` | Documentation only | `docs/m0-api-contract` |
| `test` | Test-only change | `test/m4-webhook-idempotency` |
| `refactor` | Internal change without behavior change | `refactor/m3-cache-service` |
| `perf` | Performance improvement | `perf/m3-product-query` |
| `ci` | GitHub Actions or tooling | `ci/m6-integration-tests` |
| `bench` | Benchmark apps, k6, results | `bench/m7-k6-read` |
| `build` | Docker, build system | `build/m1-multi-stage-docker` |
| `infra` | Docker Compose, Caddy, server infra | `infra/m1-compose` |
| `revert` | Revert a previous commit | `revert/m4-broken-migration` |

Rules:

- Use lowercase and hyphens. No spaces, underscores, or uppercase.
- Include the milestone (`m0`–`m8`) or issue number. Issue number is preferred
  when the issue exists: `feat/42-refresh-token`.
- Do not use generic names like `update`, `fix`, `wip`, or `test`.

## 3. Commit messages

Use Conventional Commits:

```text
<type>(<scope>): <imperative summary>

[optional body]

[optional footer]
```

Allowed types: `feat`, `fix`, `chore`, `docs`, `test`, `refactor`, `perf`, `ci`,
`bench`, `build`, `revert`.

Allowed scopes (use the closest one):

```text
auth, users, products, categories, cart, orders, coupons, reviews,
payments, media, cache, queue, db, config, observability, security,
infra, ci, bench, docs, deps
```

Examples:

```text
feat(auth): add refresh token rotation
fix(orders): lock product rows before stock decrement
feat(media): issue presigned PUT URL for product images
chore(deps): bump drizzle-orm to 0.44.2
ci: add MySQL and Redis service containers
docs(api): document idempotency key behavior
bench(k6): add cached read scenario
```

Rules:

- Summary is imperative, lowercase after the colon, no trailing period.
- Keep the summary under 72 characters.
- Explain *why* in the body, not *what* (the diff shows what).
- Reference the issue in the footer if not using `Closes #N` in the PR:
  `Refs #42`.
- Breaking changes must include `!` after the type/scope and a
  `BREAKING CHANGE:` footer.
- Do not commit generated files unless the repository explicitly tracks them.
- Do not commit secrets, even in an "example" form with real values.

## 4. Pull request rules

Every change goes through a PR. Even solo work uses a PR so that CI, review,
and history are visible to recruiters and future maintainers.

### Before opening a PR

1. Rebase on latest `main`.
2. Run locally:
   ```bash
   bun run lint
   bun run typecheck
   bun run test:unit
   bun run test:integration
   ```
3. Confirm no secrets or `.env` files are staged:
   ```bash
   git status
   git diff --cached
   ```
4. Update documentation if behavior, commands, or contracts changed.

### PR title

The PR title becomes the squash commit message. It must follow Conventional
Commits. CI validates it.

Good:

```text
feat(orders): add atomic stock reservation at checkout
```

Bad:

```text
update code
fix stuff
WIP
```

### PR description

Use `.github/pull_request_template.md`. Minimum content:

- Linked issue: `Closes #42`
- What changed and why
- How it was tested (commands and results)
- Risk and rollback plan
- Checklist: tests, docs, secrets, benchmark impact

### PR size

- Target: under 400 changed lines.
- Hard limit: about 800 changed lines unless it is a generated lockfile or
  migration. Split larger work into stacked PRs.
- Do not mix refactoring, feature work, and formatting in one PR.

### Draft PRs

Open a draft PR early if you want CI feedback or need help. Mark it ready only
when all acceptance criteria are met and CI is green.

### Merge strategy

Only **Squash and Merge** is allowed.

- One PR becomes one commit on `main`.
- Use the PR title as the squash commit message.
- Delete the branch after merge.
- Do not use merge commits or rebase merges.

Commands:

```bash
gh pr create --fill --base main
gh pr checks --watch
gh pr merge --squash --delete-branch
```

## 5. Review and self-review

Because this is a solo project, CI is the primary gate. Still perform a
self-review before merging:

1. Open the "Files changed" tab.
2. Read every changed line as if someone else wrote it.
3. Check for debug logs, commented-out code, TODOs without issues, secrets,
   and accidental unrelated changes.
4. Confirm the acceptance criteria are covered by tests or manual evidence.
5. Confirm the rollback plan is realistic.

If a second reviewer is available, require one approval. Otherwise, do not
bypass CI.

## 6. Branch protection

`main` is protected by a GitHub Ruleset with these settings:

| Setting | Value |
|---|---|
| Require a pull request before merging | Enabled |
| Required approvals | 0 for solo; raise to 1 when a reviewer exists |
| Required status checks | `CI required` |
| Require branches to be up to date | Enabled |
| Require conversation resolution | Enabled |
| Require linear history | Enabled |
| Block force pushes | Enabled |
| Restrict deletions | Enabled |
| Allow auto-merge | Enabled |
| Automatically delete head branches | Enabled |
| Include administrators | Enabled |

Do not add every CI job as a required check. Add only `CI required`, the stable
summary job. The individual jobs can be skipped or renamed without breaking
branch protection.

## 7. Releases and tags

Versioning follows Semantic Versioning:

- `v0.x.y` during development.
- `v1.0.0` at the first production-ready release.
- `v1.x.y` for backward-compatible additions/fixes.
- `v2.0.0` only for breaking API changes.

Tag creation:

```bash
git switch main
git pull --ff-only
git tag -a v0.1.0 -m "v0.1.0: M1 foundation"
git push origin v0.1.0
```

The `Release` workflow creates a GitHub Release with generated notes. Tags do
not deploy by themselves; deployment happens from `main` after CI passes. This
avoids double deployments.

## 8. Hotfix process

A hotfix is still a normal branch and PR:

1. Create `fix/<issue>-<description>` from `main`.
2. Add a regression test first.
3. Fix the issue with the smallest safe change.
4. Run the full local check suite.
5. Open a PR, get CI green, squash merge.
6. Deploy through the normal pipeline.
7. Tag a patch release (`v1.0.1`) if the fix is user-visible.
8. Update the issue and any incident notes.

Do not create a permanent hotfix branch.

## 9. Handling failing CI

1. Open the failing job log.
2. Reproduce the failing command locally with the same environment variables.
3. Fix the root cause. Do not delete or weaken a test just to get green.
4. If the failure is infrastructure-related, rerun the job once.
5. If it still fails, comment on the PR with the error and the suspected cause.
6. Never merge with a red required check.

## 10. Handling merge conflicts

Prefer rebase:

```bash
git fetch origin
git rebase origin/main
# resolve conflicts
git add <files>
git rebase --continue
git push --force-with-lease
```

Do not use `git merge origin/main` on a feature branch. Do not force-push after
review without telling the reviewer.

## 11. What not to do

- Do not commit directly to `main`.
- Do not push `.env`, credentials, tokens, database dumps, or private keys.
- Do not disable a test, lint rule, or type check to make CI pass.
- Do not change CI/CD or branch protection in the same PR as a feature unless
  the issue explicitly requires it.
- Do not run `git push --force` on `main`.
- Do not create long-lived feature branches.
- Do not mix unrelated changes in one PR.
- Do not use `latest` as the only deploy tag; use the immutable `sha-<short>`
  tag produced by the Deploy workflow.
- Do not run benchmarks on GitHub-hosted runners.

## 12. Weekly rhythm

With 10–20 hours per week:

| Day | Activity | Time |
|---|---|---:|
| Monday | Pick 2–3 issues, update project board, create branches | 30 min |
| Wednesday | Check blockers, review CI failures, adjust scope | 15 min |
| Friday | Demo, update docs, close issues, write weekly notes | 30 min |

Keep process light. The goal is a visible, reliable trail of work, not
ceremony.
