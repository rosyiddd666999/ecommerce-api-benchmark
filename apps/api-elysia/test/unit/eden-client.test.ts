import { describe, expect, it } from "bun:test";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

describe("Eden Treaty type-safe client", () => {
  it("calls /health, /api/v1, and auth lifecycle routes with full strict TypeScript inference", async () => {
    const { app } = createTestAppBundle();
    const api = createTestClient(app);

    const healthRes = await api.health.get();
    expect(healthRes.status).toBe(200);
    expect(healthRes.error).toBeNull();
    expect(healthRes.data?.status).toBe("ok");
    expect(healthRes.data?.version).toBe("0.1.0");

    const v1Res = await api.api.v1.get();
    expect(v1Res.status).toBe(200);
    expect(v1Res.data?.data.name).toBe("niche-ecommerce-api");

    const registerRes = await api.api.v1.auth.register.post({
      name: "Eden User",
      email: "eden@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    expect(registerRes.status).toBe(201);
    expect(registerRes.error).toBeNull();
    expect(registerRes.data?.data.user.email).toBe("eden@example.com");
    expect(registerRes.data?.data.user.role).toBe("customer");

    const loginRes = await api.api.v1.auth.login.post({
      email: "eden@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    expect(loginRes.status).toBe(200);
    const accessToken = loginRes.data?.data.access_token ?? "";
    const refreshToken = loginRes.data?.data.refresh_token ?? "";
    expect(accessToken.length).toBeGreaterThan(10);

    const meRes = await api.api.v1.auth.me.get({
      headers: bearerAuthHeader(accessToken),
    });
    expect(meRes.status).toBe(200);
    expect(meRes.data?.data.email).toBe("eden@example.com");
    expect(meRes.data?.data.addresses).toEqual([]);

    const patchRes = await api.api.v1.users.me.patch(
      {
        name: "Eden Updated",
      },
      {
        headers: bearerAuthHeader(accessToken),
      },
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.data?.data.name).toBe("Eden Updated");

    const refreshRes = await api.api.v1.auth.refresh.post({
      refresh_token: refreshToken,
    });
    expect(refreshRes.status).toBe(200);
    const rotatedAccess = refreshRes.data?.data.access_token ?? "";

    const logoutRes = await api.api.v1.auth.logout.post(undefined, {
      headers: bearerAuthHeader(rotatedAccess),
    });
    expect(logoutRes.status).toBe(204);
  });
});
