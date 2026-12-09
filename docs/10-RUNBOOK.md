# 10 — Operations Runbook

This runbook is for the person deploying and operating the v1 service. Follow it
literally. If a command is not in this document, do not improvise on production;
open an issue or ask for review first.

## 1. Production facts

| Item | Value |
|---|---|
| Host | Ubuntu 24.x (`amd64`) VPS (minimum 4 vCPU / 8 GB / 80 GB recommended) |
| OS | Ubuntu 24.04 LTS |
| App directory | `/opt/niche-ecommerce` (or symlinked from a user path via `DATA_SYMLINK_SOURCE`, e.g. `~/rosyid/niche-ecommerce`) |
| Compose file | `/opt/niche-ecommerce/infra/docker-compose.prod.yml` |
| Environment file | `/opt/niche-ecommerce/.env.production` |
| Domain | `DOMAIN` environment variable in GitHub Environment `production` (e.g. `ecommerce-test-api.brancline.web.id`) |
| Object domain | `S3_DOMAIN` (e.g. `ecommerce-test-storage.brancline.web.id` or `storage.<DOMAIN>`); same A/AAAA record |
| TLS | Caddy, automatic Let's Encrypt |
| Database | MySQL 8.4 container, named volume |
| Cache/queue | Redis 7.4 container |
| Object storage | MinIO container |
| Images | GHCR, immutable `sha-<short>` tags |
| Deploy user | `deploy`, SSH key only, member of `docker` group |
| Backup directory | `/opt/niche-ecommerce/backups` |
| Logs | Docker json-file with rotation |

Do not run the benchmark on the production host while serving traffic. Use a
separate maintenance window or a separate host.

## 2. Access and secrets

### Required GitHub Environment secrets

Environment `production`:

| Secret | Purpose |
|---|---|
| `VPS_HOST` | Server IP or hostname |
| `VPS_USER` | `deploy` |
| `VPS_SSH_KEY` | Private key for deploy user |
| `VPS_KNOWN_HOSTS` | Pinned host key |

Environment variables (not secrets):

| Variable | Purpose |
|---|---|
| `DOMAIN` | Public domain used by the environment URL and deploy script |

### Runtime secrets

Stored only in `/opt/niche-ecommerce/.env.production` with mode `600`, owned by
`deploy`:

```dotenv
NODE_ENV=production
COMPOSE_PROJECT_NAME=niche-ecommerce
PORT=3000
APP_URL=https://example.com
API_URL=https://example.com
ALLOWED_ORIGINS=https://example.com
TRUST_PROXY=true
LOG_LEVEL=info
TZ=UTC
DOMAIN=example.com
# Placeholder for manual compose commands; deploy.sh always overrides it.
API_IMAGE=ghcr.io/example/niche-ecommerce/api-elysia:sha-0000000

DATABASE_URL=mysql://app:CHANGE_ME@mysql:3306/niche_ecommerce
DATABASE_POOL_SIZE=20
MYSQL_ROOT_PASSWORD=CHANGE_ME
MYSQL_DATABASE=niche_ecommerce
MYSQL_USER=app
MYSQL_PASSWORD=CHANGE_ME

REDIS_URL=redis://:CHANGE_ME@redis:6379
REDIS_PASSWORD=CHANGE_ME

S3_ENDPOINT=http://minio:9000
S3_PUBLIC_ENDPOINT=https://storage.example.com
S3_PUBLIC_URL=https://storage.example.com/ecommerce
S3_DOMAIN=storage.example.com
S3_REGION=us-east-1
S3_BUCKET=ecommerce
S3_ACCESS_KEY=CHANGE_ME
S3_SECRET_KEY=CHANGE_ME
S3_FORCE_PATH_STYLE=true
MINIO_ROOT_USER=CHANGE_ME
MINIO_ROOT_PASSWORD=CHANGE_ME

JWT_ACCESS_SECRET=CHANGE_ME_32_BYTES_MIN
JWT_REFRESH_SECRET=CHANGE_ME_32_BYTES_MIN
JWT_ACCESS_TTL=15m
JWT_REFRESH_TTL=7d
COOKIE_SECURE=true
COOKIE_DOMAIN=example.com

PAYMENT_PROVIDER=stripe
SHIPPING_FLAT_IDR=15000
STRIPE_SECRET_KEY=sk_live_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_SUCCESS_URL=https://example.com/checkout/success
STRIPE_CANCEL_URL=https://example.com/checkout/cancel

QUEUE_PREFIX=ecommerce
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USER=CHANGE_ME
SMTP_PASSWORD=CHANGE_ME
EMAIL_FROM=no-reply@example.com

ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=CHANGE_ME
METRICS_ENABLED=true
OTEL_ENABLED=false
GRAFANA_ADMIN_PASSWORD=CHANGE_ME
RATE_LIMIT_ENABLED=true
BENCHMARK_MODE=false
```

Rules:

- Never commit `.env.production`.
- Never paste secrets into an issue, PR, chat, or screenshot.
- `DOMAIN` is the public domain; Caddy uses it.
- `API_IMAGE` is only a placeholder for manual `docker compose` commands.
  `deploy.sh` always overrides it with the immutable image being deployed.
- `MYSQL_PASSWORD` must match the password in `DATABASE_URL`.
- `REDIS_PASSWORD` must match the password in `REDIS_URL`.
- `S3_ACCESS_KEY` and `S3_SECRET_KEY` must match `MINIO_ROOT_USER` and
  `MINIO_ROOT_PASSWORD`.
- `S3_ENDPOINT` is the internal MinIO address used by the API.
- `S3_PUBLIC_ENDPOINT` is the public HTTPS address used to sign browser uploads.
- `S3_PUBLIC_URL` must be `https://<S3_DOMAIN>/<bucket>`. Do not point it at the
  MinIO console port.
- `S3_DOMAIN` is required and needs its own DNS A/AAAA record pointing at the
  same server; `storage.<DOMAIN>` is the recommended value.
- Generate URL-safe random secrets cleanly with `openssl rand -hex 24` (or `openssl rand -hex 32` for `JWT_*`), because `+`, `/`, or `=` inside connection URLs can break DSN parsing unless percent-encoded.
- Rotate `JWT_*` secrets by deploying a version that accepts old and new keys,
  then remove the old key. Plan for all sessions to be invalidated if rotation is
  urgent.
- Rotate Stripe keys in the Stripe dashboard and update the env file during a
  maintenance window.
- MinIO keys are rotated by creating a new access key, updating the env file, and
  restarting the API.

## 3. First-time server setup

### Automated bootstrap (recommended)

On a fresh Ubuntu 24.x (`amd64`) host, run `infra/scripts/bootstrap-vps.sh` as `root`
(or via `sudo`). It idempotently installs Docker Engine, Docker Compose plugin,
`ufw`, `fail2ban`, and `unattended-upgrades`, creates the `deploy` user, configures
firewall rules (`OpenSSH`, `80/tcp`, `443/tcp`), optionally symlinks
`DATA_SYMLINK_SOURCE` -> `/opt/niche-ecommerce`, and generates `.env.production`
with `chmod 600` without echoing secrets to stdout:

```bash
sudo DOMAIN=ecommerce-test-api.brancline.web.id \
  S3_DOMAIN=ecommerce-test-storage.brancline.web.id \
  DATA_SYMLINK_SOURCE=/home/ubuntu/rosyid/niche-ecommerce \
  PAYMENT_PROVIDER=mock \
  DEPLOY_SSH_PUBKEY="ssh-ed25519 AAAAC3... deploy-ci" \
  ./infra/scripts/bootstrap-vps.sh
```

Set `FORCE_ENV=true` only when you intentionally want to regenerate all runtime
credentials inside `/opt/niche-ecommerce/.env.production`.

### Manual equivalent steps

Run as a sudo user, not as root for daily work.

```bash
sudo apt update
sudo apt upgrade -y
sudo apt install -y ca-certificates curl gnupg git ufw fail2ban unattended-upgrades
```

Install Docker Engine and Compose plugin using the official Docker repository.
Verify:

```bash
docker --version
docker compose version
```

Create the deploy user:

```bash
sudo adduser --disabled-password --gecos "" deploy
sudo usermod -aG docker deploy
sudo mkdir -p /home/deploy/.ssh
sudo chmod 700 /home/deploy/.ssh
```

Add the CI public key to `/home/deploy/.ssh/authorized_keys`, mode `600`.

Firewall:

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status
```

Do not expose MySQL, Redis, the MinIO console, Prometheus, or Grafana publicly.
Bind them to the Docker network or `127.0.0.1`. The MinIO S3 API is exposed only
through Caddy on the `S3_DOMAIN` hostname; port 9001 stays internal.

Unattended upgrades:

```bash
sudo dpkg-reconfigure --priority=low unattended-upgrades
```

Create directories:

```bash
sudo mkdir -p /opt/niche-ecommerce/{backups,infra,releases}
sudo chown -R deploy:deploy /opt/niche-ecommerce
```

Create DNS records before starting Caddy:

| Name | Type | Value |
|---|---|---|
| `<DOMAIN>` | A/AAAA | VPS public IP |
| `storage.<DOMAIN>` or custom `S3_DOMAIN` | A/AAAA | VPS public IP |

Create `.env.production` as `deploy`, then:

```bash
chmod 600 /opt/niche-ecommerce/.env.production
```

## 4. Deploy flow

Production deploys are performed by `.github/workflows/deploy.yml` after CI on
`main` succeeds (once repository variable `DEPLOY_ENABLED=true` is set; before
M8, `deploy.yml` builds and pushes the image to GHCR and skips the SSH step).
The workflow:

1. Downloads the immutable image `ghcr.io/<owner>/<repo>/api-elysia:sha-<short>`.
2. Copies the Compose file, Caddyfile, `deploy.sh`, `backup.sh`, and `restore.sh`
   to `/opt/niche-ecommerce/infra/`.
   Note that `.github/workflows/deploy.yml` executes the remote deploy only when
   repository/environment variable `DEPLOY_ENABLED=true`.
3. Runs `infra/scripts/deploy.sh` with `IMAGE_TAG`, `API_IMAGE_BASE`, and
   `DOMAIN`.
4. The script:
   - starts MySQL, Redis, and MinIO;
   - takes a MySQL backup;
   - initializes the MinIO bucket;
   - pulls the new image and runs migrations;
   - starts services and checks `/ready`;
   - rolls back the app image if the health check fails.

Do not build on the VPS. The VPS only pulls images.

The Compose file pins tested community S3-compatible MinIO images
(`pgsty/minio:RELEASE.2026-08-04T00-00-00Z` and `pgsty/mc:RELEASE.2026-11-12T00-00-00Z`),
replacing the discontinued `minio/minio` Docker Hub images. Record any tag
upgrades in release notes. Other base images are already pinned.

If the GHCR package is private, log in once as `deploy` with a PAT that has
`read:packages`:

```bash
echo "$GHCR_PAT" | docker login ghcr.io -u <github-user> --password-stdin
```

Alternatively, make the package public in GitHub Packages settings.

### Manual deploy (emergency only)

```bash
ssh deploy@$VPS_HOST
cd /opt/niche-ecommerce
export API_IMAGE_BASE=ghcr.io/<owner>/<repo>/api-elysia
./infra/scripts/deploy.sh sha-<short>
```

`deploy.sh` reads `DOMAIN` from `.env.production` automatically if `DOMAIN` is
not exported in the shell. Before manual deploy, confirm the image exists:

```bash
docker manifest inspect ghcr.io/<owner>/<repo>/api-elysia:sha-<short>
```

### Rollback

The deploy script stores the previous tag in `.last-good-image`. To roll back:

```bash
cd /opt/niche-ecommerce
export API_IMAGE_BASE=ghcr.io/<owner>/<repo>/api-elysia
./infra/scripts/deploy.sh "$(cat .last-good-image)"
```

If migrations are not backward compatible, rollback requires a database restore.
That is why migrations must be expand/contract. Do not downgrade the schema
blindly.

## 5. Health checks

```bash
curl -fsS https://$DOMAIN/health
curl -fsS https://$DOMAIN/ready
docker compose --project-name niche-ecommerce --env-file .env.production -f infra/docker-compose.prod.yml ps
```

Expected:

- `/health` returns `200` with `status: ok`.
- `/ready` returns `200` with MySQL, Redis, and MinIO `ok`.
- All containers are `running` or `healthy`.

Check logs:

```bash
docker compose --project-name niche-ecommerce --env-file .env.production -f infra/docker-compose.prod.yml logs --tail=200 api
docker compose --project-name niche-ecommerce --env-file .env.production -f infra/docker-compose.prod.yml logs --tail=200 caddy
```

Never use `docker compose down -v` on production. It deletes volumes.

## 6. Backup

### Automated MySQL backup

Add a host cron job as `deploy`:

```cron
15 2 * * * BACKUP_MINIO=true /opt/niche-ecommerce/infra/scripts/backup.sh >> /opt/niche-ecommerce/backups/backup.log 2>&1
```

`BACKUP_REMOTE`, `BACKUP_MINIO`, and `BACKUP_RETENTION_DAYS` are shell environment
variables; they are not read from `.env.production`. Set them in the cron line if
needed.

`backup.sh` must:

- Run `mysqldump --single-transaction --quick --routines --triggers`.
- Compress with `gzip` and validate integrity (`gzip -t`).
- Optionally mirror and archive the MinIO bucket when `BACKUP_MINIO=true`
  (`tar -tzf` verified).
- Name archives with UTC timestamp and git SHA (`chmod 600`).
- Keep 7 daily backups (configurable via `BACKUP_RETENTION_DAYS`).
- Copy off-host via `rclone` if `BACKUP_REMOTE` is configured.
- Fail loudly if the dump is empty or corrupt.

Manual backup (MySQL + MinIO):

```bash
cd /opt/niche-ecommerce
BACKUP_MINIO=true IMAGE_TAG="$(cat .last-good-image 2>/dev/null || echo manual)" \
  ./infra/scripts/backup.sh
```

### Restore drill

Run after provisioning and quarterly on staging/non-serving hosts (never on live
serving traffic without approval). Use `infra/scripts/restore.sh` to validate
archives (`gzip -t` / `tar -tzf`), restore MySQL, verify `TABLE_COUNT >= 1`, and
optionally mirror the MinIO bucket archive back into object storage:

```bash
cd /opt/niche-ecommerce
./infra/scripts/restore.sh \
  backups/<timestamp>-<tag>.sql.gz \
  backups/<timestamp>-<tag>-minio.tar.gz
```

For unattended verification drills, pass `--yes` (`./infra/scripts/restore.sh --yes ...`).
Override `COMPOSE_PROJECT_NAME`, `COMPOSE_FILE`, `ENV_FILE`, or `BACKUP_DIR` when
rehearsing against an isolated Compose project. After restore on a live host:

```bash
curl -fsS https://$DOMAIN/ready
```

Record every restore drill outcome in an issue.

## 7. Database operations

### Run migrations manually

```bash
cd /opt/niche-ecommerce
docker compose --project-name niche-ecommerce --env-file .env.production -f infra/docker-compose.prod.yml run --rm --entrypoint bun api \
  run db:migrate
```

### Inspect slow queries

```bash
docker compose --project-name niche-ecommerce --env-file .env.production \
  -f infra/docker-compose.prod.yml exec mysql sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -e "SHOW FULL PROCESSLIST;"'
```

Enable slow query log only during investigation and disable it afterward.

### Disk usage

```bash
df -h
docker system df
du -sh /opt/niche-ecommerce/backups
```

Prune unused images older than 7 days:

```bash
docker image prune -af --filter "until=168h"
```

Do not prune volumes.

## 8. TLS and domain

Caddy obtains and renews certificates automatically for both the API domain and
the object-storage domain. Verify:

```bash
curl -I https://$DOMAIN
curl -I https://$S3_DOMAIN
docker compose --project-name niche-ecommerce --env-file .env.production -f infra/docker-compose.prod.yml logs --tail=100 caddy
```

If issuance fails:

- Confirm both the `DOMAIN` and `S3_DOMAIN` DNS A/AAAA records point to the
  server.
- Confirm ports 80 and 443 are open.
- Confirm no other process binds port 80/443.
- Check rate limits at Let's Encrypt; do not retry in a tight loop.

## 9. Monitoring and alerts

Grafana and Prometheus are bound to `127.0.0.1` on the server. Access them
through an SSH tunnel:

```bash
ssh -L 3001:127.0.0.1:3001 -L 9090:127.0.0.1:9090 deploy@$VPS_HOST
```

Then open `http://localhost:3001` for Grafana and `http://localhost:9090` for
Prometheus.

Minimum dashboards:

- Request rate, error rate, p95 latency.
- CPU, memory, disk.
- MySQL connections, slow queries.
- Redis memory and evictions.
- Container restarts.
- Backup success.

Alert thresholds (starting points):

| Alert | Threshold |
|---|---|
| API 5xx rate | > 2% for 5 minutes |
| API p95 | > 1s for 5 minutes |
| Disk | > 80% |
| Memory | > 90% for 10 minutes |
| `/ready` failing | 2 consecutive checks |
| Backup missing | No file in 26 hours |
| Certificate expiry | < 14 days |

Alerts must go to a channel the operator actually reads. Do not rely on a
dashboard nobody opens.

## 10. Incident response

### Severity

| Severity | Definition | Response |
|---|---|---|
| SEV1 | Site down, payment broken, data loss | Immediate |
| SEV2 | Major feature broken, high errors | Same day |
| SEV3 | Minor bug, workaround exists | This week |
| SEV4 | Cosmetic or backlog | Next planning |

### First 10 minutes

1. Acknowledge the alert.
2. Check `https://$DOMAIN/health` and `/ready`.
3. Check container status and recent deploys.
4. Check error logs and 5xx rate.
5. If the incident started after a deploy, roll back first, investigate second.
6. Post a short status update: what is broken, since when, who is on it.

### Rollback decision

Roll back if:

- The deploy is the likely cause.
- The fix is not obvious within 15 minutes.
- Data integrity or payments are affected.

Do not roll back if:

- The new migration is not backward compatible and no restore has been verified.
- The issue is external (Stripe outage, DNS, network).

### Communication

- Use one incident channel.
- Update every 30 minutes for SEV1.
- Do not speculate about root cause.
- After resolution, write a blameless postmortem within 48 hours.

## 11. Common failures

| Symptom | Likely cause | Action |
|---|---|---|
| `/ready` returns 503 | MySQL/Redis/MinIO down | Check container logs and disk |
| API 502 from Caddy | API container not listening | Check `docker compose ps`, app logs |
| Login fails for all users | JWT secret changed | Confirm env file; redeploy |
| Payment webhook 400 | Wrong webhook secret or raw body parsed | Check Stripe secret and raw-body handling |
| Images 403 | MinIO policy or presigned URL expired | Check bucket policy and clock |
| Disk full | Old images/backups/logs | Prune images, rotate logs, move backups |
| MySQL connection exhausted | Pool too large or leak | Check `Threads_connected`, restart API if needed |
| High p95 after deploy | Cold cache or migration lock | Check cache warmup, DB locks |
| Container restart loop | Bad env or migration failure | Read logs, fix env, redeploy |
| TLS expired | Caddy failed renewal | Check DNS/ports, restart Caddy |

## 12. Security operations

- Keep the host patched; reboot after kernel updates.
- Review `docker scout` or CI security findings weekly.
- Rotate secrets on a schedule and after any suspected leak.
- Remove former operator SSH keys immediately.
- Do not install a self-hosted GitHub Actions runner on the production host.
- Do not expose Docker socket to containers.
- Do not run containers as root when avoidable.
- Keep `/metrics` private or token-protected.
- Review admin users quarterly.
- Test restore, not just backup.

## 13. Maintenance windows

Use a maintenance window for:

- MySQL major upgrades.
- Destructive migrations.
- Secret rotation that invalidates sessions.
- Benchmark runs on the production host.

During a window:

1. Announce start and expected duration.
2. Take a backup.
3. Put up a maintenance page if needed.
4. Perform the change.
5. Verify `/health`, `/ready`, login, product list, and checkout in mock mode.
6. Announce completion.

## 14. Decommission / disaster recovery

If the host is lost:

1. Provision a new VPS with the same setup.
2. Restore the latest backup.
3. Update DNS to the new IP.
4. Set GitHub `VPS_HOST` to the new IP.
5. Deploy the last good image.
6. Verify checkout in mock mode before enabling Stripe live keys.

Targets:

- RPO: 24 hours (daily backup).
- RTO: 4 hours for a single-host failure.

These targets are acceptable for v1 portfolio scale. Revisit before accepting real
revenue.
