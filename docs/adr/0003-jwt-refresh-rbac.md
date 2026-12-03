# ADR-0003: JWT access and refresh tokens with RBAC

- Status: Accepted
- Date: 2026-12-03
- Deciders: maintainer
- Supersedes: none
- Superseded by: none

## Context

The legacy application has no usable authorization and stores unsafe user data.
The rewrite needs stateless request authentication for performance, a way to
revoke sessions, and two roles: `customer` and `admin`. The API is consumed by a
web client and potentially a mobile client.

## Decision

Use short-lived JWT access tokens (15 minutes) and rotating refresh tokens
(7 days). Access tokens are sent in the `Authorization: Bearer` header. Refresh
tokens are set as an `HttpOnly`, `Secure`, `SameSite=Lax` cookie and also
returned in the response body for mobile clients. Refresh token hashes are stored
in `refresh_tokens`; every refresh revokes the old token and issues a new one.
Use role-based access control with `customer` and `admin`.

## Consequences

### Positive

- Access checks do not require a database round trip.
- Sessions can be revoked by revoking refresh tokens.
- Rotation limits the damage of a stolen refresh token.
- Works for browser and mobile clients.

### Negative

- Access tokens cannot be revoked before expiry without a denylist.
- Refresh token handling adds database writes to login/refresh.
- The body-plus-cookie approach must be documented carefully to avoid confusion.

### Neutral

- Password reset and email verification are deferred to v1.1.
- Social login is out of scope.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Server sessions only | More database load and less mobile-friendly |
| Long-lived JWT only | No practical revocation |
| OAuth provider | Too much scope for v1 |
| API keys only | Not suitable for end users |

## References

- `docs/07-API-CONTRACT.md`
- `docs/08-DATA-MODEL.md`
