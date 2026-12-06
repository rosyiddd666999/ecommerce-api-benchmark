import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";
import { createJwtService } from "../../src/auth/jwt";
import { hashPassword } from "../../src/auth/password";
import {
  createAuthTokenService,
  MemoryRefreshTokenStore,
} from "../../src/auth/token-service";
import { MemoryCategoryRepository } from "../../src/catalog/category-repository";
import { MemoryProductRepository } from "../../src/catalog/product-repository";
import { resolveUniqueSlug, slugify } from "../../src/catalog/slug";
import { MemoryUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";

async function setupCategoryTestApp(referencedCategoryIds = new Set<number>()) {
  const users = new MemoryUserRepository();
  const tokenStore = new MemoryRefreshTokenStore();
  const categories = new MemoryCategoryRepository((id) =>
    referencedCategoryIds.has(id),
  );
  const jwt = createJwtService({
    accessSecret: "unit-category-access-secret-32-chars",
    accessTtl: "15m",
  });
  const tokenService = createAuthTokenService({
    jwt,
    store: tokenStore,
    refreshTtl: "7d",
  });

  const admin = users.seedUser({
    name: "Admin User",
    email: "admin-cat@example.com",
    phone: null,
    passwordHash: await hashPassword("AdminHorseBattery1!"),
    role: "admin",
    active: true,
    addresses: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  tokenStore.setUser({ id: admin.id, role: "admin", active: true });

  const customer = users.seedUser({
    name: "Customer User",
    email: "cust-cat@example.com",
    phone: null,
    passwordHash: await hashPassword("CustHorseBattery1!"),
    role: "customer",
    active: true,
    addresses: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  tokenStore.setUser({ id: customer.id, role: "customer", active: true });

  const adminToken = await jwt.signAccessToken({
    userId: admin.id,
    role: "admin",
    sid: "adm-cat-1",
  });
  const customerToken = await jwt.signAccessToken({
    userId: customer.id,
    role: "customer",
    sid: "cust-cat-1",
  });

  const app = createApp({
    auth: {
      users,
      jwt,
      tokenService,
      cookie: { secure: false, maxAgeSeconds: tokenService.refreshTtlSeconds },
    },
    catalog: {
      categories,
      products: new MemoryProductRepository(categories),
      publicAssetBaseUrl: "http://localhost:9000/ecommerce",
    },
  });

  return { app, api: createTestClient(app), adminToken, customerToken };
}

describe("Slug utilities", () => {
  it("normalizes diacritics and allocates numeric suffixes on collision", async () => {
    expect(slugify("Elektronik & Audio!")).toBe("elektronik-audio");
    expect(slugify("Café Crème")).toBe("cafe-creme");

    const taken = new Set(["elektronik", "elektronik-2"]);
    expect(
      await resolveUniqueSlug("Elektronik", async (s) => taken.has(s)),
    ).toBe("elektronik-3");
  });
});

describe("Category CRUD routes (unit)", () => {
  it("supports public reads, enforces admin RBAC on writes, resolves slug collisions, and prevents deleting referenced categories", async () => {
    const referenced = new Set<number>([1]);
    const { api, app, adminToken, customerToken } =
      await setupCategoryTestApp(referenced);

    // Unauthenticated & customer writes rejected
    const anonCreate = await api.api.v1.categories.post({
      name: "Elektronik",
    });
    expect(anonCreate.status).toBe(401);

    const custCreate = await api.api.v1.categories.post(
      { name: "Elektronik" },
      { headers: bearerAuthHeader(customerToken) },
    );
    expect(custCreate.status).toBe(403);

    // Admin creates category with image_key
    const created1 = await api.api.v1.categories.post(
      { name: "Electronics & Audio", image_key: "categories/1.webp" },
      { headers: bearerAuthHeader(adminToken) },
    );
    expect(created1.status).toBe(201);
    expect(created1.data?.data.slug).toBe("electronics-audio");
    expect(created1.data?.data.image_url).toBe(
      "http://localhost:9000/ecommerce/categories/1.webp",
    );

    // Different name that slugifies to the same base receives -2 suffix
    const created2 = await api.api.v1.categories.post(
      { name: "Electronics Audio" },
      { headers: bearerAuthHeader(adminToken) },
    );
    expect(created2.status).toBe(201);
    expect(created2.data?.data.slug).toBe("electronics-audio-2");

    // Duplicate name (case-insensitive) returns 409 CONFLICT
    const dupRes = await api.api.v1.categories.post(
      { name: "electronics audio" },
      { headers: bearerAuthHeader(adminToken) },
    );
    expect(dupRes.status).toBe(409);

    // Public list & get by id
    const listRes = await api.api.v1.categories.get();
    expect(listRes.status).toBe(200);
    expect(listRes.data?.data).toHaveLength(2);

    const cat1Id = created1.data?.data.id ?? 0;
    const cat2Id = created2.data?.data.id ?? 0;

    const getRes = await api.api.v1.categories({ id: cat1Id }).get();
    expect(getRes.status).toBe(200);
    expect(getRes.data?.data.name).toBe("Electronics & Audio");

    // Invalid ID & missing ID errors
    const badId = await app.handle(
      new Request("http://localhost/api/v1/categories/not-a-number"),
    );
    expect(badId.status).toBe(400);

    const missing = await api.api.v1.categories({ id: 9999 }).get();
    expect(missing.status).toBe(404);

    // Admin update updates slug & clears image_url
    const patched = await api.api.v1
      .categories({ id: cat2Id })
      .patch(
        { name: "Audio Gear", image_key: null },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(patched.status).toBe(200);
    expect(patched.data?.data.slug).toBe("audio-gear");
    expect(patched.data?.data.image_url).toBeNull();

    // Deleting referenced category returns 409 CONFLICT
    const delReferenced = await api.api.v1
      .categories({ id: cat1Id })
      .delete(undefined, { headers: bearerAuthHeader(adminToken) });
    expect(delReferenced.status).toBe(409);

    // Deleting unreferenced category returns 204
    const delOk = await api.api.v1
      .categories({ id: cat2Id })
      .delete(undefined, { headers: bearerAuthHeader(adminToken) });
    expect(delOk.status).toBe(204);
  });
});
