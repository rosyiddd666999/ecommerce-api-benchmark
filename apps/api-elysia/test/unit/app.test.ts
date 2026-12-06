import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";
import { resolveClientIp } from "../../src/http/client-ip";

describe("createApp composition and /api/v1 base plugin", () => {
  it("serves GET /api/v1 with base metadata and security headers without binding a port", async () => {
    const app = createApp();
    const res = await app.handle(new Request("http://localhost/api/v1"));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: {
        name: "niche-ecommerce-api",
        version: "0.1.0",
        status: "ok",
      },
    });
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin",
    );
  });

  it("returns 503 on GET /ready when readinessProbes are omitted", async () => {
    const app = createApp();
    const res = await app.handle(new Request("http://localhost/ready"));

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      status: "error",
      code: "SERVICE_UNAVAILABLE",
      checks: {
        mysql: "error",
        redis: "error",
        minio: "error",
      },
    });
  });
});

describe("CORS policy", () => {
  it("allows configured origin on GET and OPTIONS preflight", async () => {
    const app = createApp({
      allowedOrigins: ["http://localhost:3001", "https://shop.example.com"],
    });

    const getRes = await app.handle(
      new Request("http://localhost/api/v1", {
        headers: { Origin: "https://shop.example.com" },
      }),
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("access-control-allow-origin")).toBe(
      "https://shop.example.com",
    );
    expect(getRes.headers.get("access-control-allow-credentials")).toBe("true");

    const preflightRes = await app.handle(
      new Request("http://localhost/api/v1", {
        method: "OPTIONS",
        headers: {
          Origin: "http://localhost:3001",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
      }),
    );
    expect(preflightRes.status).toBe(204);
    expect(preflightRes.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:3001",
    );
    expect(preflightRes.headers.get("access-control-allow-credentials")).toBe(
      "true",
    );
  });

  it("does not return access-control-allow-origin for disallowed origin", async () => {
    const app = createApp({
      allowedOrigins: ["http://localhost:3001"],
    });

    const getRes = await app.handle(
      new Request("http://localhost/api/v1", {
        headers: { Origin: "https://evil.example" },
      }),
    );
    expect(getRes.headers.get("access-control-allow-origin")).toBeNull();

    const preflightRes = await app.handle(
      new Request("http://localhost/api/v1", {
        method: "OPTIONS",
        headers: {
          Origin: "https://evil.example",
          "Access-Control-Request-Method": "GET",
        },
      }),
    );
    expect(preflightRes.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("resolveClientIp", () => {
  it("uses forwarded headers when trustProxy is true", () => {
    const reqWithXff = new Request("http://localhost/api/v1", {
      headers: {
        "x-forwarded-for": "203.0.113.10, 10.0.0.2",
        "x-real-ip": "198.51.100.5",
      },
    });
    expect(resolveClientIp(reqWithXff, "10.0.0.1", true)).toBe("203.0.113.10");

    const reqWithRealIp = new Request("http://localhost/api/v1", {
      headers: {
        "x-real-ip": "198.51.100.5",
      },
    });
    expect(resolveClientIp(reqWithRealIp, "10.0.0.1", true)).toBe(
      "198.51.100.5",
    );
  });

  it("ignores spoofed forwarding headers when trustProxy is false", () => {
    const req = new Request("http://localhost/api/v1", {
      headers: {
        "x-forwarded-for": "203.0.113.10",
        "x-real-ip": "198.51.100.5",
      },
    });
    expect(resolveClientIp(req, "192.0.2.44", false)).toBe("192.0.2.44");
    expect(resolveClientIp(req, undefined, false)).toBe("127.0.0.1");
  });
});
