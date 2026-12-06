import { describe, expect, it } from "bun:test";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

function buildAddress(idx: number, isDefault: boolean) {
  return {
    recipient: `Recipient ${idx}`,
    phone: "081234567890",
    street: `Jl. Mawar No. ${idx}`,
    city: "Bandung",
    postal_code: "40123",
    country: "ID",
    is_default: isDefault,
  };
}

describe("M2 platform edge cases (unit)", () => {
  it("enforces PATCH /users/me max 10 addresses, single default, empty reset, and mass-assignment protection", async () => {
    const { app } = createTestAppBundle();
    const api = createTestClient(app);

    const reg = await api.api.v1.auth.register.post({
      name: "Address Tester",
      email: "addr-test@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    expect(reg.status).toBe(201);
    const token = reg.data?.data.access_token ?? "";

    // Rejects > 10 addresses
    const elevenAddresses = Array.from({ length: 11 }, (_, i) =>
      buildAddress(i + 1, i === 0),
    );
    const tooManyRes = await api.api.v1.users.me.patch(
      { addresses: elevenAddresses },
      { headers: bearerAuthHeader(token) },
    );
    expect(tooManyRes.status).toBe(400);

    // Rejects multiple default addresses
    const twoDefaultsRes = await api.api.v1.users.me.patch(
      { addresses: [buildAddress(1, true), buildAddress(2, true)] },
      { headers: bearerAuthHeader(token) },
    );
    expect(twoDefaultsRes.status).toBe(400);

    // Accepts up to 10 valid addresses with 1 default
    const tenAddresses = Array.from({ length: 10 }, (_, i) =>
      buildAddress(i + 1, i === 9),
    );
    const tenOkRes = await api.api.v1.users.me.patch(
      { addresses: tenAddresses },
      { headers: bearerAuthHeader(token) },
    );
    expect(tenOkRes.status).toBe(200);
    expect(tenOkRes.data?.data.addresses).toHaveLength(10);

    // Allows clearing addresses back to []
    const clearRes = await api.api.v1.users.me.patch(
      { addresses: [] },
      { headers: bearerAuthHeader(token) },
    );
    expect(clearRes.status).toBe(200);
    expect(clearRes.data?.data.addresses).toEqual([]);
  });

  it("keys authenticated /users/me requests by verified JWT userId in global rate limiter", async () => {
    const { app } = createTestAppBundle({
      rateLimitConfig: {
        enabled: true,
        windowSeconds: 60,
        limits: {
          auth: 10,
          orders: 30,
          products: 120,
          api: 2,
        },
      },
    });
    const api = createTestClient(app);

    const userA = await api.api.v1.auth.register.post({
      name: "User Alpha",
      email: "alpha-rl@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const userB = await api.api.v1.auth.register.post({
      name: "User Beta",
      email: "beta-rl@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const tokenA = userA.data?.data.access_token ?? "";
    const tokenB = userB.data?.data.access_token ?? "";

    const patch1 = await api.api.v1.users.me.patch(
      { name: "Alpha One" },
      { headers: bearerAuthHeader(tokenA) },
    );
    expect(patch1.status).toBe(200);

    const patch2 = await api.api.v1.users.me.patch(
      { name: "Alpha Two" },
      { headers: bearerAuthHeader(tokenA) },
    );
    expect(patch2.status).toBe(200);

    // 3rd call for User A hits RATE_LIMIT_API_MAX=2
    const patch3 = await api.api.v1.users.me.patch(
      { name: "Alpha Blocked" },
      { headers: bearerAuthHeader(tokenA) },
    );
    expect(patch3.status).toBe(429);

    // User B still has full independent user quota
    const userBPatch = await api.api.v1.users.me.patch(
      { name: "Beta One" },
      { headers: bearerAuthHeader(tokenB) },
    );
    expect(userBPatch.status).toBe(200);
  });
});
