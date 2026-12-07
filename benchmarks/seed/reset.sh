#!/usr/bin/env bash
set -euo pipefail

# Reset transactional state, restore benchmark stock (products 1..100), flush Redis,
# and analyze tables between benchmark runs per docs/09-BENCHMARK.md section 5 & 7.

MYSQL_HOST="${MYSQL_HOST:-127.0.0.1}"
MYSQL_PORT="${MYSQL_PORT:-3306}"
MYSQL_USER="${MYSQL_USER:-app}"
MYSQL_PASSWORD="${MYSQL_PASSWORD:-app}"
MYSQL_DATABASE="${MYSQL_DATABASE:-ecommerce}"

REDIS_HOST="${REDIS_HOST:-127.0.0.1}"
REDIS_PORT="${REDIS_PORT:-6379}"
REDIS_PASSWORD="${REDIS_PASSWORD:-}"

SQL_RESET=$(cat <<'SQL'
SET FOREIGN_KEY_CHECKS = 0;
TRUNCATE TABLE coupon_redemptions;
TRUNCATE TABLE order_items;
TRUNCATE TABLE reviews;
TRUNCATE TABLE orders;
TRUNCATE TABLE cart_items;
TRUNCATE TABLE carts;
TRUNCATE TABLE outbox;
TRUNCATE TABLE processed_events;
SET FOREIGN_KEY_CHECKS = 1;

UPDATE products
SET quantity = 1000000, sold = 0
WHERE id BETWEEN 1 AND 100;

UPDATE products
SET sold = 0
WHERE id > 100;

ANALYZE TABLE categories, products, orders, order_items, outbox;
SQL
)

run_mysql() {
  if command -v mysql >/dev/null 2>&1; then
    MYSQL_PWD="$MYSQL_PASSWORD" mysql \
      -h "$MYSQL_HOST" \
      -P "$MYSQL_PORT" \
      -u "$MYSQL_USER" \
      "$MYSQL_DATABASE"
    return
  fi

  local mysql_cid=""
  mysql_cid=$(docker compose ps -q mysql 2>/dev/null || true)
  if [ -z "$mysql_cid" ]; then
    mysql_cid=$(docker ps --filter "name=mysql" --filter "status=running" -q | head -n 1 || true)
  fi
  if [ -n "$mysql_cid" ]; then
    docker exec -i "$mysql_cid" \
      mysql -uroot -p"${MYSQL_ROOT_PASSWORD:-root}" "$MYSQL_DATABASE"
    return
  fi

  echo "Error: neither local 'mysql' client nor a running MySQL container was found." >&2
  exit 1
}

run_redis_flush() {
  if command -v redis-cli >/dev/null 2>&1; then
    if [ -n "$REDIS_PASSWORD" ]; then
      redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" -a "$REDIS_PASSWORD" --no-auth-warning FLUSHDB >/dev/null
    else
      redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" FLUSHDB >/dev/null
    fi
    return
  fi

  local redis_cid=""
  redis_cid=$(docker compose ps -q redis 2>/dev/null || true)
  if [ -z "$redis_cid" ]; then
    redis_cid=$(docker ps --filter "name=redis" --filter "status=running" -q | head -n 1 || true)
  fi
  if [ -n "$redis_cid" ]; then
    if [ -n "$REDIS_PASSWORD" ]; then
      docker exec "$redis_cid" redis-cli -a "$REDIS_PASSWORD" --no-auth-warning FLUSHDB >/dev/null
    else
      docker exec "$redis_cid" redis-cli FLUSHDB >/dev/null
    fi
    return
  fi

  echo "Error: neither local 'redis-cli' nor a running Redis container was found." >&2
  exit 1
}

echo "[reset.sh] Resetting MySQL benchmark tables in '${MYSQL_DATABASE}'..."
printf '%s\n' "$SQL_RESET" | run_mysql

echo "[reset.sh] Flushing Redis benchmark database..."
run_redis_flush

echo "[reset.sh] Benchmark state reset complete."
