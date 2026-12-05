import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";

describe("GET /health", () => {
  it("returns ok liveness payload without external dependencies", async () => {
    const app = createApp();
    const res = await app.handle(new Request("http://localhost/health"));

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      uptime_seconds: number;
      version: string;
    };
    expect(body.status).toBe("ok");
    expect(typeof body.uptime_seconds).toBe("number");
    expect(body.uptime_seconds).toBeGreaterThanOrEqual(0);
    expect(body.version).toBe("0.1.0");
  });
});

describe("GET /ready", () => {
  it("returns 200 when all dependency probes succeed", async () => {
    const app = createApp({
      readinessProbes: {
        mysql: async () => {},
        redis: async () => {},
        minio: async () => {},
      },
    });

    const res = await app.handle(new Request("http://localhost/ready"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "ok",
      checks: {
        mysql: "ok",
        redis: "ok",
        minio: "ok",
      },
    });
  });

  it("returns 503 when a dependency fails or times out", async () => {
    const app = createApp({
      readinessTimeoutMs: 50,
      readinessProbes: {
        mysql: async () => {},
        redis: async () => {
          throw new Error("redis down");
        },
        minio: () => new Promise(() => {}),
      },
    });

    const res = await app.handle(new Request("http://localhost/ready"));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      status: "error",
      code: "SERVICE_UNAVAILABLE",
      checks: {
        mysql: "ok",
        redis: "error",
        minio: "error",
      },
    });
  });
});
