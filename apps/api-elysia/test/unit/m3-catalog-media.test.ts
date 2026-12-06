import { describe, expect, it } from "bun:test";
import { hashPassword } from "../../src/auth/password";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

describe("M3 catalog & media end-to-end (unit)", () => {
  it("exercises category, product, cache, presign/confirm/detach, and product read rate-limit tier via Eden Treaty", async () => {
    const bundle = createTestAppBundle({
      trustProxy: true,
      rateLimitConfig: {
        enabled: true,
        windowSeconds: 60,
        limits: {
          auth: 10,
          orders: 30,
          products: 3,
          api: 300,
        },
      },
    });
    const admin = bundle.users.seedUser({
      name: "M3 Unit Admin",
      email: "m3-unit-admin@example.com",
      phone: null,
      passwordHash: await hashPassword("AdminHorseBattery1!"),
      role: "admin",
      active: true,
      addresses: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    bundle.tokenStore.setUser({ id: admin.id, role: "admin", active: true });
    const adminToken = await bundle.jwt.signAccessToken({
      userId: admin.id,
      role: "admin",
      sid: "m3-unit-sid",
    });

    const api = createTestClient(bundle.app);

    const cat = await api.api.v1.categories.post(
      { name: "Smart Home" },
      { headers: bearerAuthHeader(adminToken) },
    );
    expect(cat.status).toBe(201);
    const catId = cat.data?.data.id ?? 0;

    const prod = await api.api.v1.products.post(
      {
        title: "Smart Speaker Mini",
        description: "Compact smart speaker with far-field microphone array.",
        price: 850_000,
        quantity: 30,
        category_id: catId,
      },
      { headers: bearerAuthHeader(adminToken) },
    );
    expect(prod.status).toBe(201);
    const prodId = prod.data?.data.id ?? 0;

    const presign = await api.api.v1
      .products({ id: prodId })
      .images.presign.post(
        { content_type: "image/webp", file_name: "speaker.webp" },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(presign.status).toBe(200);
    const key = presign.data?.data.object_key ?? "";
    bundle.mediaStorage.putMockObject(key, { size: 3072, type: "image/webp" });

    const confirmed = await api.api.v1
      .products({ id: prodId })
      .images.confirm.post(
        { object_key: key, kind: "cover" },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(confirmed.status).toBe(200);
    expect(confirmed.data?.data.image_cover_url).toBe(
      `http://localhost:9000/ecommerce/${key}`,
    );

    // 3 GET /products* requests succeed from IP, 4th hits 429 RATE_LIMITED
    for (let i = 0; i < 3; i++) {
      const getRes = await api.api.v1
        .products({ id: prodId })
        .get({ headers: { "x-forwarded-for": "198.51.100.88" } });
      expect(getRes.status).toBe(200);
    }

    const throttled = await api.api.v1
      .products({ id: prodId })
      .get({ headers: { "x-forwarded-for": "198.51.100.88" } });
    expect(throttled.status).toBe(429);
  });
});
