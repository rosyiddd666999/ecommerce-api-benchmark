#!/usr/bin/env bash
set -Eeuo pipefail

IMAGE_TAG="${1:-${IMAGE_TAG:-}}"
DOMAIN="${DOMAIN:-}"
API_IMAGE_BASE="${API_IMAGE_BASE:-}"

if [ -z "$IMAGE_TAG" ]; then
  echo "Usage: $0 <sha-xxxxxxx>" >&2
  exit 1
fi

if ! [[ "$IMAGE_TAG" =~ ^sha-[0-9a-f]{7,40}$ ]]; then
  echo "Invalid image tag: $IMAGE_TAG" >&2
  exit 1
fi

if [ -z "$API_IMAGE_BASE" ]; then
  echo "API_IMAGE_BASE is required, for example ghcr.io/owner/repo/api-elysia" >&2
  exit 1
fi


SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/infra/docker-compose.prod.yml"
ENV_FILE="$ROOT_DIR/.env.production"
BACKUP_SCRIPT="$ROOT_DIR/infra/scripts/backup.sh"
STATE_FILE="$ROOT_DIR/.last-good-image"

if [ ! -f "$COMPOSE_FILE" ]; then
  echo "Missing compose file: $COMPOSE_FILE" >&2
  exit 1
fi

if [ ! -f "$ENV_FILE" ]; then
  echo "Missing env file: $ENV_FILE" >&2
  exit 1
fi

if [ -z "$DOMAIN" ]; then
  DOMAIN="$(grep -E '^DOMAIN=' "$ENV_FILE" | tail -n1 | cut -d= -f2- | tr -d '[:space:]' || true)"
fi

if [ -z "$DOMAIN" ]; then
  echo "DOMAIN is required (set env var or define DOMAIN in .env.production)" >&2
  exit 1
fi

if [ ! -x "$BACKUP_SCRIPT" ]; then
  echo "Backup script is missing or not executable: $BACKUP_SCRIPT" >&2
  exit 1
fi

export API_IMAGE="${API_IMAGE_BASE}:${IMAGE_TAG}"
export DOMAIN

COMPOSE=(
  docker compose
  --project-name niche-ecommerce
  --env-file "$ENV_FILE"
  -f "$COMPOSE_FILE"
)

PREVIOUS_TAG=""
if [ -f "$STATE_FILE" ]; then
  PREVIOUS_TAG="$(tr -d '[:space:]' < "$STATE_FILE")"
fi

health_ok() {
  if ! "${COMPOSE[@]}" exec -T api bun -e \
    'fetch("http://127.0.0.1:3000/ready", { signal: AbortSignal.timeout(3000) }).then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))'; then
    return 1
  fi

  if [ -n "$DOMAIN" ]; then
    for _ in $(seq 1 60); do
      if curl -fsS --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/ready" >/dev/null 2>&1; then
        return 0
      fi
      sleep 5
    done
    return 1
  fi

  return 0
}

echo "Deploying $API_IMAGE"
echo "Previous good image: ${PREVIOUS_TAG:-none}"

"${COMPOSE[@]}" pull api worker
"${COMPOSE[@]}" up -d --wait mysql redis minio

echo "Backing up the database before migration..."
IMAGE_TAG="$IMAGE_TAG" "$BACKUP_SCRIPT"

echo "Initializing the object storage bucket..."
"${COMPOSE[@]}" --profile init run --rm minio-init

echo "Running database migrations..."
"${COMPOSE[@]}" run --rm --no-deps --entrypoint bun api run db:migrate

echo "Starting application containers..."
"${COMPOSE[@]}" up -d --wait api worker
"${COMPOSE[@]}" up -d caddy prometheus grafana

if health_ok; then
  printf '%s\n' "$IMAGE_TAG" > "$STATE_FILE"
  chmod 600 "$STATE_FILE"
  echo "Deploy succeeded: $IMAGE_TAG"
  "${COMPOSE[@]}" ps
  docker image prune -af --filter "until=168h" >/dev/null || true
  exit 0
fi

echo "Health check failed for $IMAGE_TAG" >&2
"${COMPOSE[@]}" logs --tail=200 api worker >&2 || true

if [ -n "$PREVIOUS_TAG" ] && [ "$PREVIOUS_TAG" != "$IMAGE_TAG" ]; then
  echo "Rolling back to $PREVIOUS_TAG" >&2
  export API_IMAGE="${API_IMAGE_BASE}:${PREVIOUS_TAG}"
  "${COMPOSE[@]}" pull api worker || true
  "${COMPOSE[@]}" up -d --wait api worker
  "${COMPOSE[@]}" up -d caddy prometheus grafana

  if health_ok; then
    echo "Rollback healthy: $PREVIOUS_TAG" >&2
  else
    echo "Rollback also failed; manual intervention required" >&2
  fi
else
  echo "No previous good image available for rollback" >&2
fi

exit 1
