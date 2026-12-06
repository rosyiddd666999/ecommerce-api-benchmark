import type Redis from "ioredis";
import type { AppConfig } from "../config/env";

export type RateLimitTier = "auth" | "orders" | "products" | "api";
export type RateLimitKeyType = "ip" | "user";

export interface RateLimitRule {
  tier: RateLimitTier;
  keyType: RateLimitKeyType;
}

export interface RateLimitConfig {
  enabled: boolean;
  windowSeconds: number;
  limits: Record<RateLimitTier, number>;
  keyPrefix?: string;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetEpochSeconds: number;
  retryAfterSeconds: number;
}

export interface RateLimitStore {
  consume(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitDecision>;
}

const DEFAULT_WINDOW_SECONDS = 60;

const REDIS_FIXED_WINDOW_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
local ttl = redis.call("TTL", KEYS[1])
if ttl < 0 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { current, ttl }
`;

function buildDecision(
  count: number,
  ttlSeconds: number,
  limit: number,
  nowMs = Date.now(),
): RateLimitDecision {
  const safeTtl = Math.max(1, ttlSeconds);
  const allowed = count <= limit;
  return {
    allowed,
    limit,
    remaining: Math.max(0, limit - count),
    resetEpochSeconds: Math.floor(nowMs / 1000) + safeTtl,
    retryAfterSeconds: allowed ? 0 : safeTtl,
  };
}

/**
 * Atomic Redis fixed-window rate limit store backed by Lua EVAL.
 */
export class RedisRateLimitStore implements RateLimitStore {
  constructor(private readonly redis: Redis) {}

  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitDecision> {
    if (this.redis.status === "wait") {
      await this.redis.connect();
    }

    const raw = (await this.redis.eval(
      REDIS_FIXED_WINDOW_LUA,
      1,
      key,
      String(windowSeconds),
    )) as [number | string, number | string];

    const count = Number(raw[0]);
    const ttl = Number(raw[1]);
    return buildDecision(count, ttl, limit);
  }
}

interface MemoryBucket {
  count: number;
  expiresAtMs: number;
}

/**
 * Deterministic in-memory rate limit store for fast unit tests.
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, MemoryBucket>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitDecision> {
    const currentMs = this.now();
    const existing = this.buckets.get(key);

    if (!existing || existing.expiresAtMs <= currentMs) {
      const expiresAtMs = currentMs + windowSeconds * 1000;
      this.buckets.set(key, { count: 1, expiresAtMs });
      return buildDecision(1, windowSeconds, limit, currentMs);
    }

    existing.count += 1;
    const ttlSeconds = Math.ceil((existing.expiresAtMs - currentMs) / 1000);
    return buildDecision(existing.count, ttlSeconds, limit, currentMs);
  }

  clear(): void {
    this.buckets.clear();
  }
}

export function createRateLimitConfigFromAppConfig(
  config: Pick<AppConfig, "rateLimit">,
): RateLimitConfig {
  return {
    enabled: config.rateLimit.enabled,
    windowSeconds: DEFAULT_WINDOW_SECONDS,
    limits: {
      auth: config.rateLimit.authMax,
      orders: config.rateLimit.ordersMax,
      products: config.rateLimit.productsMax,
      api: config.rateLimit.apiMax,
    },
  };
}

/**
 * Resolve rate limit tier and key strategy per docs/07-API-CONTRACT.md section 5.
 */
export function resolveRateLimitRule(
  method: string,
  pathname: string,
): RateLimitRule | null {
  const normalizedMethod = method.toUpperCase();

  if (pathname === "/api/v1/auth" || pathname.startsWith("/api/v1/auth/")) {
    return { tier: "auth", keyType: "ip" };
  }

  if (normalizedMethod === "POST" && pathname === "/api/v1/orders") {
    return { tier: "orders", keyType: "user" };
  }

  if (
    normalizedMethod === "GET" &&
    (pathname === "/api/v1/products" ||
      pathname.startsWith("/api/v1/products/"))
  ) {
    return { tier: "products", keyType: "ip" };
  }

  if (pathname.startsWith("/api/v1/")) {
    return { tier: "api", keyType: "user" };
  }

  return null;
}

export function applyRateLimitHeaders(
  headers: Record<string, string | number | undefined>,
  decision: RateLimitDecision,
): void {
  headers["x-ratelimit-limit"] = String(decision.limit);
  headers["x-ratelimit-remaining"] = String(decision.remaining);
  headers["x-ratelimit-reset"] = String(decision.resetEpochSeconds);

  if (!decision.allowed) {
    headers["retry-after"] = String(decision.retryAfterSeconds);
  }
}
