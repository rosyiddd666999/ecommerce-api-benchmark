# ADR-0008: GitHub Flow without a develop branch

- Status: Accepted
- Date: 2026-12-03
- Deciders: maintainer
- Supersedes: none
- Superseded by: none

## Context

The legacy repository has long-lived `develop_mode` and `production_mode`
branches that drifted behind `main`. There is one maintainer and no parallel
release team. Long-lived branches add merge cost without providing isolation.

## Decision

Use GitHub Flow:

- `main` is the only long-lived branch and is always deployable.
- Create short-lived branches from `main`.
- Open a PR, require `CI required`, squash merge, delete the branch.
- Deploy automatically after CI succeeds on `main`.
- Use tags and GitHub Releases for versions.
- Use a short-lived hotfix branch from `main` for production fixes.

Delete `develop_mode` and `production_mode` after tagging the legacy code as
`archive/express-v1`.

## Consequences

### Positive

- Less drift and fewer merge conflicts.
- Every merge is deployable.
- Simpler instructions for a junior developer.
- CI runs on every change.

### Negative

- Incomplete features must be hidden behind flags or kept out of `main`.
- No staging branch; staging must be a separate deployment or preview if needed.
- A broken merge can block deploys until fixed or reverted.

### Neutral

- A future team may introduce release branches if the cadence requires it.
- Tags remain the release record.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Git Flow with `develop` | Unnecessary for one maintainer |
| Long-lived release branches | Drift and merge overhead |
| Direct commits to `main` | No review or CI gate |
| Trunk-based with feature flags only | Flags add complexity not needed in v1 |

## References

- `docs/01-WORKFLOW.md`
- `docs/04-CI-CD.md`
