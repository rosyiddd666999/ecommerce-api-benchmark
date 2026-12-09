#!/usr/bin/env bash
set -Eeuo pipefail

# Provision an Ubuntu 24.x (amd64) host for production Docker Compose deployment.
# Safe to re-run (idempotent). Never prints generated secret values to stdout.

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "Run this script as root or via sudo." >&2
  exit 1
fi

DOMAIN="${DOMAIN:-ecommerce-test-api.brancline.web.id}"
S3_DOMAIN="${S3_DOMAIN:-ecommerce-test-storage.brancline.web.id}"
DEPLOY_USER="${DEPLOY_USER:-deploy}"
APP_DIR="${APP_DIR:-/opt/niche-ecommerce}"
DATA_SYMLINK_SOURCE="${DATA_SYMLINK_SOURCE:-}"
PAYMENT_PROVIDER="${PAYMENT_PROVIDER:-mock}"
STRIPE_SECRET_KEY="${STRIPE_SECRET_KEY:-sk_test_replace_me}"
STRIPE_WEBHOOK_SECRET="${STRIPE_WEBHOOK_SECRET:-whsec_replace_me}"
SMTP_HOST="${SMTP_HOST:-smtp.example.com}"
SMTP_PORT="${SMTP_PORT:-587}"
SMTP_USER="${SMTP_USER:-}"
SMTP_PASSWORD="${SMTP_PASSWORD:-}"
EMAIL_FROM="${EMAIL_FROM:-no-reply@brancline.web.id}"
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@brancline.web.id}"
DEPLOY_SSH_PUBKEY="${DEPLOY_SSH_PUBKEY:-}"
FORCE_ENV="${FORCE_ENV:-false}"

echo "[bootstrap] Updating apt packages and installing baseline tooling..."
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates \
  curl \
  fail2ban \
  git \
  gnupg \
  openssl \
  ufw \
  unattended-upgrades

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "[bootstrap] Installing official Docker Engine + Compose plugin..."
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  # shellcheck disable=SC1091
  . /etc/os-release
  ARCH="$(dpkg --print-architecture)"
  cat >/etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${UBUNTU_CODENAME:-${VERSION_CODENAME:-noble}}
Components: stable
Architectures: ${ARCH}
Signed-By: /etc/apt/keyrings/docker.asc
EOF
  apt-get update
  apt-get install -y --no-install-recommends \
    docker-ce \
    docker-ce-cli \
    containerd.io \
    docker-buildx-plugin \
    docker-compose-plugin
fi

systemctl enable --now docker
systemctl enable --now fail2ban

if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  echo "[bootstrap] Creating deploy user '$DEPLOY_USER'..."
  adduser --disabled-password --gecos "" "$DEPLOY_USER"
fi
usermod -aG docker "$DEPLOY_USER"

mkdir -p "/home/${DEPLOY_USER}/.ssh"
touch "/home/${DEPLOY_USER}/.ssh/authorized_keys"
if [ -n "$DEPLOY_SSH_PUBKEY" ]; then
  if ! grep -Fqx "$DEPLOY_SSH_PUBKEY" "/home/${DEPLOY_USER}/.ssh/authorized_keys"; then
    printf '%s\n' "$DEPLOY_SSH_PUBKEY" >>"/home/${DEPLOY_USER}/.ssh/authorized_keys"
  fi
fi
chmod 700 "/home/${DEPLOY_USER}/.ssh"
chmod 600 "/home/${DEPLOY_USER}/.ssh/authorized_keys"
chown -R "${DEPLOY_USER}:${DEPLOY_USER}" "/home/${DEPLOY_USER}/.ssh"

echo "[bootstrap] Configuring UFW firewall (OpenSSH, 80/tcp, 443/tcp)..."
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
ufw status

if [ -n "$DATA_SYMLINK_SOURCE" ] && [ "$DATA_SYMLINK_SOURCE" != "$APP_DIR" ]; then
  echo "[bootstrap] Creating directory '$DATA_SYMLINK_SOURCE' and linking '$APP_DIR'..."
  mkdir -p "${DATA_SYMLINK_SOURCE}/backups" \
    "${DATA_SYMLINK_SOURCE}/infra/scripts" \
    "${DATA_SYMLINK_SOURCE}/infra/prometheus" \
    "${DATA_SYMLINK_SOURCE}/infra/grafana/provisioning/datasources" \
    "${DATA_SYMLINK_SOURCE}/infra/grafana/provisioning/dashboards" \
    "${DATA_SYMLINK_SOURCE}/releases"
  chown -R "${DEPLOY_USER}:${DEPLOY_USER}" "$DATA_SYMLINK_SOURCE"
  ln -sfn "$DATA_SYMLINK_SOURCE" "$APP_DIR"
else
  mkdir -p "${APP_DIR}/backups" \
    "${APP_DIR}/infra/scripts" \
    "${APP_DIR}/infra/prometheus" \
    "${APP_DIR}/infra/grafana/provisioning/datasources" \
    "${APP_DIR}/infra/grafana/provisioning/dashboards" \
    "${APP_DIR}/releases"
  chown -R "${DEPLOY_USER}:${DEPLOY_USER}" "$APP_DIR"
fi

ENV_FILE="${APP_DIR}/.env.production"
if [ ! -f "$ENV_FILE" ] || [ "$FORCE_ENV" = "true" ]; then
  echo "[bootstrap] Generating ${ENV_FILE} with random 48-char hex secrets (chmod 600)..."
  MYSQL_ROOT_PASS="$(openssl rand -hex 24)"
  MYSQL_APP_PASS="$(openssl rand -hex 24)"
  REDIS_PASS="$(openssl rand -hex 24)"
  MINIO_USER="minio_$(openssl rand -hex 6)"
  MINIO_PASS="$(openssl rand -hex 24)"
  JWT_ACCESS="$(openssl rand -hex 32)"
  JWT_REFRESH="$(openssl rand -hex 32)"
  ADMIN_PASS="$(openssl rand -hex 16)"
  GRAFANA_PASS="$(openssl rand -hex 16)"

  umask 077
  cat >"$ENV_FILE" <<EOF
NODE_ENV=production
COMPOSE_PROJECT_NAME=niche-ecommerce
PORT=3000
APP_URL=https://${DOMAIN}
API_URL=https://${DOMAIN}
ALLOWED_ORIGINS=https://${DOMAIN}
TRUST_PROXY=true
LOG_LEVEL=info
TZ=UTC
DOMAIN=${DOMAIN}
API_IMAGE=ghcr.io/rosyiddd666999/ecommerce-api-benchmark/api-elysia:latest

DATABASE_URL=mysql://app:${MYSQL_APP_PASS}@mysql:3306/niche_ecommerce
DATABASE_POOL_SIZE=20
MYSQL_ROOT_PASSWORD=${MYSQL_ROOT_PASS}
MYSQL_DATABASE=niche_ecommerce
MYSQL_USER=app
MYSQL_PASSWORD=${MYSQL_APP_PASS}

REDIS_URL=redis://:${REDIS_PASS}@redis:6379
REDIS_PASSWORD=${REDIS_PASS}

S3_ENDPOINT=http://minio:9000
S3_PUBLIC_ENDPOINT=https://${S3_DOMAIN}
S3_PUBLIC_URL=https://${S3_DOMAIN}/ecommerce
S3_DOMAIN=${S3_DOMAIN}
S3_REGION=us-east-1
S3_BUCKET=ecommerce
S3_ACCESS_KEY=${MINIO_USER}
S3_SECRET_KEY=${MINIO_PASS}
S3_FORCE_PATH_STYLE=true
MINIO_ROOT_USER=${MINIO_USER}
MINIO_ROOT_PASSWORD=${MINIO_PASS}

JWT_ACCESS_SECRET=${JWT_ACCESS}
JWT_REFRESH_SECRET=${JWT_REFRESH}
JWT_ACCESS_TTL=15m
JWT_REFRESH_TTL=7d
COOKIE_SECURE=true
COOKIE_DOMAIN=${DOMAIN}

PAYMENT_PROVIDER=${PAYMENT_PROVIDER}
SHIPPING_FLAT_IDR=15000
STRIPE_SECRET_KEY=${STRIPE_SECRET_KEY}
STRIPE_WEBHOOK_SECRET=${STRIPE_WEBHOOK_SECRET}
STRIPE_SUCCESS_URL=https://${DOMAIN}/checkout/success
STRIPE_CANCEL_URL=https://${DOMAIN}/checkout/cancel

QUEUE_PREFIX=ecommerce
SMTP_HOST=${SMTP_HOST}
SMTP_PORT=${SMTP_PORT}
SMTP_USER=${SMTP_USER}
SMTP_PASSWORD=${SMTP_PASSWORD}
EMAIL_FROM=${EMAIL_FROM}

ADMIN_EMAIL=${ADMIN_EMAIL}
ADMIN_PASSWORD=${ADMIN_PASS}
METRICS_ENABLED=true
OTEL_ENABLED=false
GRAFANA_ADMIN_PASSWORD=${GRAFANA_PASS}
RATE_LIMIT_ENABLED=true
BENCHMARK_MODE=false
EOF
  chmod 600 "$ENV_FILE"
  chown "${DEPLOY_USER}:${DEPLOY_USER}" "$ENV_FILE"
else
  echo "[bootstrap] Preserving existing ${ENV_FILE} (set FORCE_ENV=true to overwrite)."
fi

echo "[bootstrap] Done. Verify DNS records for ${DOMAIN} and ${S3_DOMAIN} before deploying."
