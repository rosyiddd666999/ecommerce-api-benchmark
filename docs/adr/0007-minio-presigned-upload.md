# ADR-0007: MinIO presigned uploads, defer image processing

- Status: Accepted
- Date: 2026-12-03
- Deciders: maintainer
- Supersedes: none
- Superseded by: none

## Context

The legacy app stores uploads on the local filesystem. That does not survive
container restarts cleanly and does not scale. The v1 rewrite needs product and
category images with a realistic upload flow, but image resizing and orphan
cleanup are not essential to the core commerce flow.

## Decision

Use MinIO with S3-compatible APIs. The API issues short-lived presigned PUT URLs;
the client uploads directly to MinIO, then confirms the object key. Store object
keys in MySQL and generate public URLs at serialization time. Do not proxy file
bytes through the API.

The API talks to MinIO over the internal endpoint (`S3_ENDPOINT`). Presigned URLs
are signed with a public HTTPS endpoint (`S3_PUBLIC_ENDPOINT`) backed by Caddy, so
browsers never need the internal Docker hostname. Public object URLs use
`S3_PUBLIC_URL=https://<S3_DOMAIN>/<bucket>`.

Defer resizing, WebP conversion, thumbnail generation, and orphan cleanup to
v1.1.

## Consequences

### Positive

- No large file bodies through the API.
- S3-compatible path to a managed object store later.
- Simple local setup with the MinIO console.

### Negative

- Clients can upload oversized or wrong-content files unless the server verifies
  the object after upload.
- No image optimization in v1.
- Orphaned objects can accumulate.

### Neutral

- Bucket policy must allow public read for product images, or the API must issue
  signed read URLs. v1 uses a public read bucket for simplicity.
- The API verifies content type and size on confirm.
- A separate `S3_DOMAIN` DNS record and TLS certificate are required.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Local disk uploads | Not container-friendly; legacy behavior |
| Proxy uploads through API | Memory and bandwidth pressure |
| Cloudinary | Vendor cost and external dependency |
| Full image pipeline in v1 | Scope creep |

## References

- `docs/07-API-CONTRACT.md`
- `docs/08-DATA-MODEL.md`
