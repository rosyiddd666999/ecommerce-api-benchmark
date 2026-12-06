import { describe, expect, it } from "bun:test";
import { Elysia } from "elysia";
import { createApp } from "../../src/app";
import { loadConfig } from "../../src/config/env";
import { createErrorHandlerPlugin } from "../../src/plugins/error-handler";
import { createRateLimitPlugin } from "../../src/plugins/rate-limit";
import {
  createRateLimitConfigFromAppConfig,
  MemoryRateLimitStore,
  resolveRateLimitRule,
} from "../../src/rate-limit/limiter";

function createTestConfig(overrides: Record<string, string | undefined> = {}) {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    APP_URL: "http://localhost:3001",
    API_URL: "http://localhost:3000",
    ALLOWED_ORIGINS: "http://localhost:3001",
    DATABASE_URL: "mysql://app:app@127.0.0.1:3306/ecommerce_test",
    REDIS_URL: "redis://127.0.0.1:6379",
    S3_ENDPOINT: "http://127.0.0.1:9000",
    S3_BUCKET: "ecommerce",
    S3_ACCESS_KEY: "minioadmin",
    S3_SECRET_KEY: "minioadmin",
    JWT_ACCESS_SECRET: "unit-test-access-secret-value-1234",
    JWT_REFRESH_SECRET: "unit-test-refresh-secret-value-1234",
    ...overrides,
  });
}

describe("resolveRateLimitRule", () => {
  it("maps contract endpoints to exact rate limit tiers and keys", () => {
    expect(resolveRateLimitRule("POST", "/api/v1/auth/login")).toEqual({
      tier: "auth",
      keyType: "ip",
    });
    expect(resolveRateLimitRule("POST", "/api/v1/orders")).toEqual({
      tier: "orders",
      keyType: "user",
    });
    expect(resolveRateLimitRule("GET", "/api/v1/products")).toEqual({
      tier: "products",
      keyType: "ip",
    });
    expect(resolveRateLimitRule("GET", "/api/v1/products/42")).toEqual({
      tier: "products",
      keyType: "ip",
    });
    expect(resolveRateLimitRule("POST", "/api/v1/cart/items")).toEqual({
      tier: "api",
      keyType: "user",
    });
    expect(resolveRateLimitRule("GET", "/health")).toBeNull();
  });
});

describe("Tiered rate limiter middleware", () => {
  it("returns 429 RATE_LIMITED with X-RateLimit-* and Retry-After headers on the 11th auth request", async () => {
    const store = new MemoryRateLimitStore();
    const rateLimitConfig = createRateLimitConfigFromAppConfig(
      createTestConfig({ RATE_LIMIT_ENABLED: "true" }),
    );
    const app = createApp({
      trustProxy: true,
      rateLimit: { config: rateLimitConfig, store },
    }).post("/api/v1/auth/login", () => ({ data: { ok: true } }));

    for (let i = 1; i <= 10; i++) {
      const res = await app.handle(
        new Request("http://localhost/api/v1/auth/login", {
          method: "POST",
          headers: { "X-Forwarded-For": "203.0.113.99" },
        }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("x-ratelimit-limit")).toBe("10");
      expect(res.headers.get("x-ratelimit-remaining")).toBe(String(10 - i));
      expect(Number(res.headers.get("x-ratelimit-reset"))).toBeGreaterThan(0);
    }

    const blocked = await app.handle(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "X-Forwarded-For": "203.0.113.99" },
      }),
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("x-ratelimit-limit")).toBe("10");
    expect(blocked.headers.get("x-ratelimit-remaining")).toBe("0");
    expect(Number(blocked.headers.get("x-ratelimit-reset"))).toBeGreaterThan(0);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThanOrEqual(
      1,
    );

    const json = (await blocked.json()) as {
      error: { code: string; request_id: string };
    };
    expect(json.error.code).toBe("RATE_LIMITED");
    expect(json.error.request_id).toMatch(/^req_/);

    // Separate client IP still has an independent quota
    const otherIp = await app.handle(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "X-Forwarded-For": "198.51.100.77" },
      }),
    );
    expect(otherIp.status).toBe(200);
    expect(otherIp.headers.get("x-ratelimit-remaining")).toBe("9");
  });

  it("ignores spoofed X-Forwarded-For when trustProxy=false", async () => {
    const store = new MemoryRateLimitStore();
    const rateLimitConfig = createRateLimitConfigFromAppConfig(
      createTestConfig({
        RATE_LIMIT_ENABLED: "true",
        RATE_LIMIT_AUTH_MAX: "2",
      }),
    );
    const app = createApp({
      trustProxy: false,
      rateLimit: { config: rateLimitConfig, store },
    }).post("/api/v1/auth/login", () => ({ data: { ok: true } }));

    for (const fakeIp of ["1.1.1.1", "2.2.2.2"]) {
      const ok = await app.handle(
        new Request("http://localhost/api/v1/auth/login", {
          method: "POST",
          headers: { "X-Forwarded-For": fakeIp },
        }),
      );
      expect(ok.status).toBe(200);
    }

    const thirdSpoofed = await app.handle(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "X-Forwarded-For": "3.3.3.3" },
      }),
    );
    expect(thirdSpoofed.status).toBe(429);
  });

  it("applies high Track B env overrides cleanly", async () => {
    const store = new MemoryRateLimitStore();
    const rateLimitConfig = createRateLimitConfigFromAppConfig(
      createTestConfig({
        RATE_LIMIT_ENABLED: "true",
        RATE_LIMIT_AUTH_MAX: "100000",
        RATE_LIMIT_PRODUCTS_MAX: "100000",
        RATE_LIMIT_ORDERS_MAX: "100000",
        RATE_LIMIT_API_MAX: "100000",
      }),
    );
    const app = createApp({
      rateLimit: { config: rateLimitConfig, store },
    }).get("/api/v1/products/track-b-probe", () => ({ data: [] }));

    const res = await app.handle(
      new Request("http://localhost/api/v1/products/track-b-probe"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-ratelimit-limit")).toBe("100000");
    expect(res.headers.get("x-ratelimit-remaining")).toBe("99999");
  });

  it("keys orders and authenticated api routes by user ID and resets window cleanly", async () => {
    let nowMs = 1_700_000_000_000;
    const store = new MemoryRateLimitStore(() => nowMs);
    const rateLimitConfig = createRateLimitConfigFromAppConfig(
      createTestConfig({
        RATE_LIMIT_ENABLED: "true",
        RATE_LIMIT_ORDERS_MAX: "1",
        RATE_LIMIT_API_MAX: "2",
      }),
    );

    const app = new Elysia()
      .use(createErrorHandlerPlugin())
      .use(
        createRateLimitPlugin({
          config: rateLimitConfig,
          store,
          resolveUserId: (ctx) => {
            const req = (ctx as { request: Request }).request;
            return req.headers.get("x-test-user") ?? undefined;
          },
        }),
      )
      .post("/api/v1/orders", () => ({ data: { id: 1 } }))
      .post("/api/v1/cart/items", () => ({ data: { ok: true } }));

    const orderUser1 = await app.handle(
      new Request("http://localhost/api/v1/orders", {
        method: "POST",
        headers: { "x-test-user": "101" },
      }),
    );
    expect(orderUser1.status).toBe(200);
    expect(orderUser1.headers.get("x-ratelimit-limit")).toBe("1");

    const orderUser1Blocked = await app.handle(
      new Request("http://localhost/api/v1/orders", {
        method: "POST",
        headers: { "x-test-user": "101" },
      }),
    );
    expect(orderUser1Blocked.status).toBe(429);

    const orderUser2 = await app.handle(
      new Request("http://localhost/api/v1/orders", {
        method: "POST",
        headers: { "x-test-user": "202" },
      }),
    );
    expect(orderUser2.status).toBe(200);

    // Advance clock past 60s window
    nowMs += 61_000;
    const orderUser1AfterReset = await app.handle(
      new Request("http://localhost/api/v1/orders", {
        method: "POST",
        headers: { "x-test-user": "101" },
      }),
    );
    expect(orderUser1AfterReset.status).toBe(200);

    // Disabled flag bypasses rate limiting entirely
    const disabledApp = new Elysia()
      .use(createErrorHandlerPlugin())
      .use(
        createRateLimitPlugin({
          config: createRateLimitConfigFromAppConfig(
            createTestConfig({
              RATE_LIMIT_ENABLED: "false",
              RATE_LIMIT_ORDERS_MAX: "1",
            }),
          ),
          store,
        }),
      )
      .post("/api/v1/orders", () => ({ data: { id: 2 } }));

    const bypass1 = await disabledApp.handle(
      new Request("http://localhost/api/v1/orders", { method: "POST" }),
    );
    const bypass2 = await disabledApp.handle(
      new Request("http://localhost/api/v1/orders", { method: "POST" }),
    );
    expect(bypass1.status).toBe(200);
    expect(bypass2.status).toBe(200);
    expect(bypass2.headers.get("x-ratelimit-limit")).toBeNull();
  });
});
