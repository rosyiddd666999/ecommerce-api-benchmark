import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";

describe("Integration smoke: /health", () => {
  it("responds with HTTP 200", async () => {
    const app = createApp();
    const res = await app.handle(new Request("http://localhost/health"));
    expect(res.status).toBe(200);
  });
});
