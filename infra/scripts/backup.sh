#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/infra/docker-compose.prod.yml"
ENV_FILE="$ROOT_DIR/.env.production"
BACKUP_DIR="$ROOT_DIR/backups"
IMAGE_TAG="${IMAGE_TAG:-unknown}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-7}"

if [ ! -f "$COMPOSE_FILE" ] || [ ! -f "$ENV_FILE" ]; then
  echo "Missing compose file or env file." >&2
  exit 1
fi

# Compose parses all services even when we only exec into mysql.
export API_IMAGE="${API_IMAGE:-backup-only:unused}"
export DOMAIN="${DOMAIN:-localhost}"

mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP_FILE="$BACKUP_DIR/${TIMESTAMP}-${IMAGE_TAG}.sql.gz"
TMP_FILE="$DUMP_FILE.tmp"

COMPOSE=(
  docker compose
  --project-name niche-ecommerce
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

if [ -n "${BACKUP_REMOTE:-}" ]; then
  if command -v rclone >/dev/null 2>&1; then
    echo "Copying backup to $BACKUP_REMOTE"
    rclone copy "$DUMP_FILE" "$BACKUP_REMOTE"
  else
    echo "BACKUP_REMOTE is set but rclone is not installed." >&2
    exit 1
  fi
fi

find "$BACKUP_DIR" -type f -name "*.sql.gz" -mtime +"$RETENTION_DAYS" -delete

echo "Backup complete: $DUMP_FILE"
ls -lh "$DUMP_FILE"
