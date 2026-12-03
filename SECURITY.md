# Security Policy

## Supported versions

| Version | Supported |
|---|---|
| `main` | Yes |
| Latest release tag | Yes |
| Older releases | No |

## Reporting a vulnerability

Do not open a public issue for a security bug. Use GitHub's private vulnerability
reporting:

https://github.com/rosyiddd666999/niche-ecommerce-rest-api/security/advisories/new

Include:

- A description of the issue and its impact.
- Steps to reproduce or a proof of concept.
- Affected endpoint, commit, or version.
- Any suggested fix.
- Whether the issue is already public.

Do not include real customer data, production secrets, or live payment details.
Use test data and redact logs.

## Response

This is a solo-maintained portfolio project. Reports are handled on a
best-effort basis:

- Acknowledgement target: 3 business days.
- Initial assessment target: 7 business days.
- Fix timeline: depends on severity and complexity.

There is no bug bounty. Credit can be given in the advisory if requested.

## Scope

In scope:

- Authentication and authorization bypass.
- Injection, SSRF, path traversal, and unsafe deserialization.
- Payment amount or webhook signature bypass.
- Sensitive data exposure.
- Secret leakage in the repository or CI logs.
- Dependency vulnerabilities with a realistic exploit path.
- Rate-limit bypass that enables abuse.

Out of scope:

- Denial-of-service testing against production.
- Social engineering.
- Physical attacks.
- Issues in third-party services outside this repository.
- Missing security headers with no demonstrated impact.
- Reports generated only by an automated scanner without a reproducer.

## Safe testing rules

- Test only against your own local environment.
- Do not access, modify, or exfiltrate other users' data.
- Do not run load tests against production.
- Do not use real Stripe live keys.
- Stop and report immediately if you encounter real user data.

## If a secret is exposed

1. Rotate the secret immediately.
2. Remove it from the active environment.
3. Assess whether it was used.
4. Purge it from history only after rotation.
5. Document the incident and the rotation in the runbook or an incident note.

Removing a secret from the latest commit is not enough; assume it is compromised.
