# ADR-0006: Stripe plus mock payment provider

- Status: Accepted
- Date: 2026-12-03
- Deciders: maintainer
- Supersedes: none
- Superseded by: none

## Context

The legacy app only supports Midtrans, which makes local testing and a global
portfolio demo harder. The rewrite needs a real payment integration that can be
tested safely and a deterministic provider for integration tests.

## Decision

Support two payment providers behind one interface:

- `stripe`: Stripe Checkout Sessions and signed webhooks.
- `mock`: deterministic local provider that creates a fake session and can be
  completed by an explicit test endpoint or script.

Default to `mock` locally and in CI. Use `stripe` in the production demo.
Do not carry Midtrans into v1.

## Consequences

### Positive

- Realistic integration without requiring live keys in development.
- Integration tests are deterministic and offline.
- Stripe is globally recognizable and well documented.

### Negative

- Not localized for Indonesian payment methods.
- Webhook handling adds security and idempotency requirements.
- A mock provider is extra code that must not leak into production routes.

### Neutral

- Payment provider is selected by `PAYMENT_PROVIDER`.
- Refund automation is manual in v1.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Midtrans only | Harder global demo and local testing |
| Stripe only | Integration tests would need network and keys |
| No real payment | Weak portfolio evidence |
| Multiple providers in v1 | Scope creep |

## References

- `docs/07-API-CONTRACT.md`
- `docs/03-LOCAL-DEV.md`
