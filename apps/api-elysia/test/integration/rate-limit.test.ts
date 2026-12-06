import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";
import {
  createRateLimitConfigFromAppConfig,
  RedisRateLimitStore,
} from "../../src/rate-limit/limiter";
import { createRedisClient } from "../../src/redis/client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Redis-backed rate limiter", () => {
  it("enforces fixed window counters in Redis and returns 429 RATE_LIMITED with headers", async () => {
    const config = loadIntegrationConfig({
      RATE_LIMIT_ENABLED: "true",
      RATE_LIMIT_AUTH_MAX: "3",
    });
    const redis = createRedisClient({
      url: config.redis.url,
      password: config.redis.password,
    });
    const keyPrefix = `rl:int:${crypto.randomUUID()}`;

    try {
      const rateLimitConfig = {
        ...createRateLimitConfigFromAppConfig(config),
        keyPrefix,
      };
      const store = new RedisRateLimitStore(redis);
      const app = createApp({
        trustProxy: true,
        rateLimit: { config: rateLimitConfig, store },
      }).post("/api/v1/auth/login", () => ({ data: { ok: true } }));

      for (let i = 1; i <= 3; i++) {
        const res = await app.handle(
          new Request("http://localhost/api/v1/auth/login", {
            method: "POST",
            headers: { "X-Forwarded-For": "198.51.100.11" },
          }),
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-ratelimit-limit")).toBe("3");
        expect(res.headers.get("x-ratelimit-remaining")).toBe(String(3 - i));
      }

      const blocked = await app.handle(
        new Request("http://localhost/api/v1/auth/login", {
          method: "POST",
          headers: { "X-Forwarded-For": "198.51.100.11" },
        }),
      );
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get("x-ratelimit-remaining")).toBe("0");
      expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThanOrEqual(
        1,
      );

      const ttl = await redis.ttl(`${keyPrefix}:auth:ip:198.51.100.11`);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(60);

      const payload = (await blocked.json()) as {
        error: { code: string; request_id: string };
      };
      expect(payload.error.code).toBe("RATE_LIMITED");
    } finally {
      const keys = await redis.keys(`${keyPrefix}:*`);
      if (keys.length > 0) {
        await redis.del(...keys);
      }
      await redis.quit();
    }
  });
});
