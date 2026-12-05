import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";
import { loadConfig } from "../../src/config/env";
import { createReadinessResources } from "../../src/health/readiness";

function loadIntegrationConfig(
  overrides: Record<string, string | undefined> = {},
) {
  return loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: "mysql://app:app@127.0.0.1:3306/ecommerce",
    REDIS_URL: "redis://127.0.0.1:6379",
    S3_ENDPOINT: "http://127.0.0.1:9000",
    S3_BUCKET: "ecommerce",
    S3_ACCESS_KEY: "minioadmin",
    S3_SECRET_KEY: "minioadmin",
    JWT_ACCESS_SECRET: "ci-test-access-secret",
    JWT_REFRESH_SECRET: "ci-test-refresh-secret",
    ...process.env,
    ...overrides,
  });
}

describe("Integration: /health and /ready", () => {
  it("returns 200 on /health and /ready when MySQL, Redis, and MinIO are healthy", async () => {
    const config = loadIntegrationConfig();
    const { probes, close } = createReadinessResources(config);
    const app = createApp({ readinessProbes: probes });

    try {
      const healthRes = await app.handle(
        new Request("http://localhost/health"),
      );
      expect(healthRes.status).toBe(200);

      const readyRes = await app.handle(new Request("http://localhost/ready"));
      expect(readyRes.status).toBe(200);
      expect(await readyRes.json()).toEqual({
        status: "ok",
        checks: {
          mysql: "ok",
          redis: "ok",
          minio: "ok",
        },
      });
    } finally {
      await close();
    }
  });

  it("returns 503 on /ready when a dependency is unreachable", async () => {
    const config = loadIntegrationConfig({
      REDIS_URL: "redis://127.0.0.1:6398",
      REDIS_PASSWORD: "",
    });
    const { probes, close } = createReadinessResources(config);
    const app = createApp({
      readinessProbes: probes,
      readinessTimeoutMs: 1000,
    });

    try {
      const readyRes = await app.handle(new Request("http://localhost/ready"));
      expect(readyRes.status).toBe(503);
      expect(await readyRes.json()).toEqual({
        status: "error",
        code: "SERVICE_UNAVAILABLE",
        checks: {
          mysql: "ok",
          redis: "error",
          minio: "ok",
        },
      });
    } finally {
      await close();
    }
  });
});
