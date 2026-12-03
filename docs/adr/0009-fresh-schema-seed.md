# ADR-0009: Fresh schema and deterministic seed

- Status: Accepted
- Date: 2026-12-03
- Deciders: maintainer
- Supersedes: none
- Superseded by: none

## Context

The legacy Sequelize schema contains incorrect field names, missing constraints,
and unsafe user fields. Migrating that data into the new schema would require
cleaning unknown production data that does not exist for this portfolio project.

## Decision

Start with a fresh MySQL schema managed by Drizzle migrations. Do not migrate
legacy data. Provide deterministic development and test seeds with fixed IDs and
a seeded random generator. Product IDs 1–100 have very high stock for benchmark
writes.

## Consequences

### Positive

- Clean schema with correct constraints and indexes.
- Reproducible local and benchmark data.
- No legacy data-cleaning scope.

### Negative

- Any real legacy data would need a separate migration project.
- Seed changes can break tests if IDs are not stable.

### Neutral

- The legacy database is not part of the v1 deployment.
- Seed scripts are development tools, not production initialization.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Migrate legacy data | No real dataset; preserves bad schema |
| Manual SQL schema | Harder to track and review |
| Random seed | Non-reproducible tests and benchmarks |

## References

- `docs/08-DATA-MODEL.md`
- `docs/09-BENCHMARK.md`
