#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-$ROOT_DIR/infra/docker-compose.prod.yml}"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/.env.production}"
BACKUP_DIR="${BACKUP_DIR:-$ROOT_DIR/backups}"
IMAGE_TAG="${IMAGE_TAG:-unknown}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-7}"
BACKUP_MINIO="${BACKUP_MINIO:-false}"
COMPOSE_PROJECT_NAME_ARG="${COMPOSE_PROJECT_NAME:-niche-ecommerce}"

if [ ! -f "$COMPOSE_FILE" ] || [ ! -f "$ENV_FILE" ]; then
  echo "Missing compose file ($COMPOSE_FILE) or env file ($ENV_FILE)." >&2
  exit 1
fi

# Compose parses all services even when we only exec into mysql/minio.
export API_IMAGE="${API_IMAGE:-backup-only:unused}"
export DOMAIN="${DOMAIN:-localhost}"
export S3_DOMAIN="${S3_DOMAIN:-localhost}"
export GRAFANA_ADMIN_PASSWORD="${GRAFANA_ADMIN_PASSWORD:-unused}"
export ALLOWED_ORIGINS="${ALLOWED_ORIGINS:-http://localhost}"
export REDIS_PASSWORD="${REDIS_PASSWORD:-unused}"

mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP_FILE="$BACKUP_DIR/${TIMESTAMP}-${IMAGE_TAG}.sql.gz"
TMP_FILE="$DUMP_FILE.tmp"

COMPOSE=(
  docker compose
  --project-name "$COMPOSE_PROJECT_NAME_ARG"
  --env-file "$ENV_FILE"
  -f "$COMPOSE_FILE"
)

echo "Starting MySQL backup: $DUMP_FILE"

# shellcheck disable=SC2016
if ! "${COMPOSE[@]}" exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -uroot --single-transaction --quick --routines --triggers "$MYSQL_DATABASE"' \
  | gzip -c > "$TMP_FILE"; then
  rm -f "$TMP_FILE"
  echo "MySQL backup failed." >&2
  exit 1
fi

if [ ! -s "$TMP_FILE" ]; then
  rm -f "$TMP_FILE"
  echo "MySQL backup is empty." >&2
  exit 1
fi

if ! gzip -t "$TMP_FILE"; then
  rm -f "$TMP_FILE"
  echo "MySQL backup is not a valid gzip file." >&2
  exit 1
fi

mv "$TMP_FILE" "$DUMP_FILE"
chmod 600 "$DUMP_FILE"

MINIO_ARCHIVE=""
if [ "$BACKUP_MINIO" = "true" ]; then
  MINIO_CID="$("${COMPOSE[@]}" ps -q minio || true)"
  if [ -z "$MINIO_CID" ]; then
    echo "BACKUP_MINIO=true requested, but minio container is not running." >&2
    exit 1
  fi
  MINIO_USER="$(grep -E '^MINIO_ROOT_USER=' "$ENV_FILE" | tail -n1 | cut -d= -f2- || true)"
  MINIO_PASS="$(grep -E '^MINIO_ROOT_PASSWORD=' "$ENV_FILE" | tail -n1 | cut -d= -f2- || true)"
  S3_BUCKET="$(grep -E '^S3_BUCKET=' "$ENV_FILE" | tail -n1 | cut -d= -f2- || true)"
  S3_BUCKET="${S3_BUCKET:-ecommerce}"
  MINIO_NET="$(docker inspect "$MINIO_CID" --format '{{range $k, $_ := .NetworkSettings.Networks}}{{$k}}{{end}}')"
  STAGE_DIR="$(mktemp -d)"
  MINIO_ARCHIVE="$BACKUP_DIR/${TIMESTAMP}-${IMAGE_TAG}-minio.tar.gz"
  TMP_ARCHIVE="$MINIO_ARCHIVE.tmp"
  trap 'rm -rf "$STAGE_DIR" "$TMP_ARCHIVE"' EXIT

  echo "Mirroring MinIO bucket '$S3_BUCKET' into backup archive..."
  docker run --rm --network "$MINIO_NET" \
    --user "$(id -u):$(id -g)" \
    -v "$STAGE_DIR:/backup" \
    --entrypoint /bin/sh \
    pgsty/mc:RELEASE.2026-11-12T00-00-00Z \
    -c "set -euo pipefail; mc --config-dir /tmp/mc alias set src http://minio:9000 '$MINIO_USER' '$MINIO_PASS' >/dev/null; mc --config-dir /tmp/mc mirror --quiet src/'$S3_BUCKET' /backup/bucket || true"

  mkdir -p "$STAGE_DIR/bucket"
  tar -czf "$TMP_ARCHIVE" -C "$STAGE_DIR" bucket
  tar -tzf "$TMP_ARCHIVE" >/dev/null
  mv "$TMP_ARCHIVE" "$MINIO_ARCHIVE"
  chmod 600 "$MINIO_ARCHIVE"
  rm -rf "$STAGE_DIR"
  trap - EXIT
fi

if [ -n "${BACKUP_REMOTE:-}" ]; then
  if command -v rclone >/dev/null 2>&1; then
    echo "Copying backups to $BACKUP_REMOTE"
    rclone copy "$DUMP_FILE" "$BACKUP_REMOTE"
    if [ -n "$MINIO_ARCHIVE" ]; then
      rclone copy "$MINIO_ARCHIVE" "$BACKUP_REMOTE"
    fi
  else
    echo "BACKUP_REMOTE is set but rclone is not installed." >&2
    exit 1
  fi
fi

find "$BACKUP_DIR" -type f \( -name "*.sql.gz" -o -name "*.tar.gz" \) -mtime +"$RETENTION_DAYS" -delete

echo "Backup complete: $DUMP_FILE"
ls -lh "$DUMP_FILE"
if [ -n "$MINIO_ARCHIVE" ]; then
  ls -lh "$MINIO_ARCHIVE"
fi
