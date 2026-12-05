import { describe, expect, it } from "bun:test";
import {
  ConfigValidationError,
  loadConfig,
  redactConfig,
} from "../../src/config/env";

function makeValidEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    NODE_ENV: "test",
    PORT: "3000",
    APP_URL: "http://127.0.0.1:3000",
    API_URL: "http://127.0.0.1:3000",
    ALLOWED_ORIGINS: "http://localhost:3001,http://localhost:5173",
    TRUST_PROXY: "false",
    LOG_LEVEL: "error",
    DATABASE_URL: "mysql://root:root@127.0.0.1:3306/app_test",
    DATABASE_POOL_SIZE: "10",
    REDIS_URL: "redis://127.0.0.1:6379",
    S3_ENDPOINT: "http://127.0.0.1:9000",
    S3_PUBLIC_ENDPOINT: "http://127.0.0.1:9000",
    S3_PUBLIC_URL: "http://127.0.0.1:9000/ecommerce-test",
    S3_REGION: "us-east-1",
    S3_BUCKET: "ecommerce-test",
    S3_ACCESS_KEY: "minioadmin",
    S3_SECRET_KEY: "minioadmin",
    S3_FORCE_PATH_STYLE: "true",
    JWT_ACCESS_SECRET: "ci-test-access-secret",
    JWT_REFRESH_SECRET: "ci-test-refresh-secret",
    JWT_ACCESS_TTL: "15m",
    JWT_REFRESH_TTL: "7d",
    COOKIE_SECURE: "false",
    PAYMENT_PROVIDER: "mock",
    SHIPPING_FLAT_IDR: "15000",
    ADMIN_EMAIL: "Admin@Example.com",
    ADMIN_PASSWORD: "AdminPassword123!",
    RATE_LIMIT_ENABLED: "true",
    RATE_LIMIT_AUTH_MAX: "10",
    RATE_LIMIT_ORDERS_MAX: "30",
    RATE_LIMIT_PRODUCTS_MAX: "120",
    RATE_LIMIT_API_MAX: "300",
    BENCHMARK_MODE: "false",
    ...overrides,
  };
}

describe("Environment config loader", () => {
  it("parses and normalizes a valid configuration", () => {
    const config = loadConfig(makeValidEnv());

    expect(config.nodeEnv).toBe("test");
    expect(config.port).toBe(3000);
    expect(config.allowedOrigins).toEqual([
      "http://localhost:3001",
      "http://localhost:5173",
    ]);
    expect(config.admin.email).toBe("admin@example.com");
    expect(config.rateLimit.productsMax).toBe(120);
    expect(config.benchmarkMode).toBe(false);
  });

  it("fails fast on missing required vars without leaking secret values", () => {
    const secretProbe = "super-secret-value-never-log";

    let caught: unknown;
    try {
      loadConfig(
        makeValidEnv({
          DATABASE_URL: undefined,
          JWT_ACCESS_SECRET: "short",
          S3_SECRET_KEY: secretProbe,
          JWT_REFRESH_SECRET: undefined,
        }),
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ConfigValidationError);
    const message = (caught as ConfigValidationError).message;
    expect(message).toContain("DATABASE_URL");
    expect(message).toContain("JWT_ACCESS_SECRET");
    expect(message).toContain("JWT_REFRESH_SECRET");
    expect(message).not.toContain(secretProbe);
  });

  it("rejects BENCHMARK_MODE=true and weak secrets in production", () => {
    expect(() =>
      loadConfig(
        makeValidEnv({
          NODE_ENV: "production",
          BENCHMARK_MODE: "true",
          JWT_ACCESS_SECRET: "too-short-for-prod",
          JWT_REFRESH_SECRET: "too-short-for-prod",
          PAYMENT_PROVIDER: "stripe",
          STRIPE_SECRET_KEY: "sk_test_replace_me",
          STRIPE_WEBHOOK_SECRET: "whsec_replace_me",
        }),
      ),
    ).toThrow(ConfigValidationError);
  });

  it("rejects identical access and refresh JWT secrets", () => {
    const sharedSecret = "same-secret-value-at-least-32-chars-long";
    expect(() =>
      loadConfig(
        makeValidEnv({
          JWT_ACCESS_SECRET: sharedSecret,
          JWT_REFRESH_SECRET: sharedSecret,
        }),
      ),
    ).toThrow("JWT_REFRESH_SECRET");
  });

  it("redacts all secret fields in redactConfig()", () => {
    const config = loadConfig(
      makeValidEnv({
        REDIS_PASSWORD: "redis-secret-password",
        STRIPE_SECRET_KEY: "sk_test_real_123",
        STRIPE_WEBHOOK_SECRET: "whsec_real_123",
      }),
    );

    const safe = JSON.stringify(redactConfig(config));
    expect(safe).not.toContain("ci-test-access-secret");
    expect(safe).not.toContain("ci-test-refresh-secret");
    expect(safe).not.toContain("minioadmin");
    expect(safe).not.toContain("redis-secret-password");
    expect(safe).not.toContain("sk_test_real_123");
    expect(safe).not.toContain("whsec_real_123");
    expect(safe).toContain("[REDACTED]");
  });
});
