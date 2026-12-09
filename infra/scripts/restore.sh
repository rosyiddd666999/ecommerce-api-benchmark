#!/usr/bin/env bash
set -Eeuo pipefail

# Restore a verified MySQL dump (.sql.gz) and optional MinIO object archive (.tar.gz).
# Usage: ./infra/scripts/restore.sh [--yes] <mysql-dump.sql.gz> [minio-archive.tar.gz]

AUTO_CONFIRM="false"
if [ "${1:-}" = "--yes" ]; then
  AUTO_CONFIRM="true"
  shift
fi

DUMP_FILE="${1:-}"
MINIO_ARCHIVE="${2:-}"

if [ -z "$DUMP_FILE" ]; then
  echo "Usage: $0 [--yes] <mysql-dump.sql.gz> [minio-archive.tar.gz]" >&2
  exit 1
fi

if [ ! -f "$DUMP_FILE" ]; then
  echo "Backup file not found: $DUMP_FILE" >&2
  exit 1
fi

if ! gzip -t "$DUMP_FILE"; then
  echo "Corrupt MySQL backup archive: $DUMP_FILE" >&2
  exit 1
fi

if [ -n "$MINIO_ARCHIVE" ]; then
  if [ ! -f "$MINIO_ARCHIVE" ] || ! tar -tzf "$MINIO_ARCHIVE" >/dev/null; then
    echo "Invalid MinIO archive: $MINIO_ARCHIVE" >&2
    exit 1
  fi
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-$ROOT_DIR/infra/docker-compose.prod.yml}"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/.env.production}"
COMPOSE_PROJECT_NAME_ARG="${COMPOSE_PROJECT_NAME:-niche-ecommerce}"

if [ ! -f "$COMPOSE_FILE" ] || [ ! -f "$ENV_FILE" ]; then
  echo "Missing compose file ($COMPOSE_FILE) or env file ($ENV_FILE)." >&2
  exit 1
fi

# Compose parses all services even when we only exec into mysql/minio.
export API_IMAGE="${API_IMAGE:-restore-only:unused}"
export DOMAIN="${DOMAIN:-localhost}"
export S3_DOMAIN="${S3_DOMAIN:-localhost}"
export GRAFANA_ADMIN_PASSWORD="${GRAFANA_ADMIN_PASSWORD:-unused}"
export ALLOWED_ORIGINS="${ALLOWED_ORIGINS:-http://localhost}"
export REDIS_PASSWORD="${REDIS_PASSWORD:-unused}"

COMPOSE=(
  docker compose
  --project-name "$COMPOSE_PROJECT_NAME_ARG"
  --env-file "$ENV_FILE"
  -f "$COMPOSE_FILE"
)

if [ "$AUTO_CONFIRM" != "true" ]; then
  printf "This will overwrite database contents from '%s'. Continue? [y/N] " "$DUMP_FILE"
  read -r REPLY
  if [[ ! "$REPLY" =~ ^[Yy]$ ]]; then
    echo "Restore aborted."
    exit 1
  fi
fi

echo "Ensuring MySQL container is healthy..."
"${COMPOSE[@]}" up -d --wait mysql

echo "Restoring MySQL dump '$DUMP_FILE'..."
# shellcheck disable=SC2016
gzip -dc "$DUMP_FILE" | "${COMPOSE[@]}" exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot "$MYSQL_DATABASE"'

echo "Verifying restored MySQL schema & tables..."
# shellcheck disable=SC2016
TABLE_COUNT="$("${COMPOSE[@]}" exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -N -s -uroot -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE();" "$MYSQL_DATABASE"')"
echo "Restored MySQL table count: $TABLE_COUNT"
if [ "${TABLE_COUNT:-0}" -lt 1 ]; then
  echo "Restore verification failed: zero tables found." >&2
  exit 1
fi

if [ -n "$MINIO_ARCHIVE" ]; then
  "${COMPOSE[@]}" up -d --wait minio
  MINIO_CID="$("${COMPOSE[@]}" ps -q minio)"
  MINIO_USER="$(grep -E '^MINIO_ROOT_USER=' "$ENV_FILE" | tail -n1 | cut -d= -f2- || true)"
  MINIO_PASS="$(grep -E '^MINIO_ROOT_PASSWORD=' "$ENV_FILE" | tail -n1 | cut -d= -f2- || true)"
  S3_BUCKET="$(grep -E '^S3_BUCKET=' "$ENV_FILE" | tail -n1 | cut -d= -f2- || true)"
  S3_BUCKET="${S3_BUCKET:-ecommerce}"
  MINIO_NET="$(docker inspect "$MINIO_CID" --format '{{range $k, $_ := .NetworkSettings.Networks}}{{$k}}{{end}}')"
  STAGE_DIR="$(mktemp -d)"
  trap 'rm -rf "$STAGE_DIR"' EXIT

  tar -xzf "$MINIO_ARCHIVE" -C "$STAGE_DIR"
  echo "Restoring MinIO bucket '$S3_BUCKET' from '$MINIO_ARCHIVE'..."
  docker run --rm --network "$MINIO_NET" \
    -v "$STAGE_DIR:/restore:ro" \
    --entrypoint /bin/sh \
    pgsty/mc:RELEASE.2026-11-12T00-00-00Z \
    -c "set -euo pipefail; mc --config-dir /tmp/mc alias set dst http://minio:9000 '$MINIO_USER' '$MINIO_PASS' >/dev/null; mc --config-dir /tmp/mc mb --ignore-existing dst/'$S3_BUCKET' >/dev/null; mc --config-dir /tmp/mc mirror --overwrite --quiet /restore/bucket dst/'$S3_BUCKET'"
  rm -rf "$STAGE_DIR"
  trap - EXIT
fi

echo "Restore completed and verified cleanly."
