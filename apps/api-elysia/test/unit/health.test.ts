import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";

describe("GET /health", () => {
  it("returns ok liveness payload", async () => {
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
