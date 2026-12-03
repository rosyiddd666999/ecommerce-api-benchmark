# ADR-0010: Deploy immutable image tags

- Status: Accepted
- Date: 2026-12-03
- Deciders: maintainer
- Supersedes: none
- Superseded by: none

## Context

Using `latest` for production deploys makes rollback ambiguous and allows a
deploy to run a different image than the one that passed CI.

## Decision

Tag every production image with `sha-<short>` and deploy that immutable tag.
`latest` may be published as a convenience tag but is never used by the deploy
script or production compose file. Keep the previous good tag in
`.last-good-image` for rollback. Retain at least 20 recent SHA tags.

## Consequences

### Positive

- The deployed artifact is exactly the CI artifact.
- Rollback is deterministic.
- Incident investigation can map an image to a commit.

### Negative

- Registry storage grows; retention is required.
- Every deploy needs the SHA tag to be propagated to the server.

### Neutral

- Release tags and Git tags are separate from image tags.
- GitHub Actions computes the short SHA from the commit.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Deploy `latest` | Ambiguous rollback and race conditions |
| Deploy by digest only | Less readable but valid; SHA tag is friendlier |
| Build on the VPS | Slow and non-reproducible |

## References

- `docs/04-CI-CD.md`
- `docs/10-RUNBOOK.md`
- `infra/scripts/deploy.sh`
