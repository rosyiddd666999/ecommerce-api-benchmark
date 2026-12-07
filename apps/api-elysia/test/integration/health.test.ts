import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";
import { createReadinessResources } from "../../src/health/readiness";
import { loadIntegrationConfig } from "./helpers/env";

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

  it("returns 503 on /ready when MinIO is unreachable without failing startup", async () => {
    const config = loadIntegrationConfig({
      S3_ENDPOINT: "http://127.0.0.1:9999",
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
          redis: "ok",
          minio: "error",
        },
      });
    } finally {
      await close();
    }
  });
});
