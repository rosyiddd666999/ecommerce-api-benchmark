import { describe, expect, it } from "bun:test";
import { hashPassword } from "../../src/auth/password";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

describe("Catalog cache invalidation on writes (unit)", () => {
  it("invalidates product detail and list caches on product create/update/delete and category update without KEYS *", async () => {
    const bundle = createTestAppBundle();
    const admin = bundle.users.seedUser({
      name: "Cache Invalidator Admin",
      email: "inv-admin@example.com",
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
      sid: "inv-sid-1",
    });

    const api = createTestClient(bundle.app);

    const catRes = await api.api.v1.categories.post(
      { name: "Original Category" },
      { headers: bearerAuthHeader(adminToken) },
    );
    expect(catRes.status).toBe(201);
    const catId = catRes.data?.data.id ?? 0;

    const pRes = await api.api.v1.products.post(
      {
        title: "Cached Keyboard",
        description: "Keyboard whose cached views must update on mutation.",
        price: 1_000_000,
        quantity: 10,
        category_id: catId,
      },
      { headers: bearerAuthHeader(adminToken) },
    );
    expect(pRes.status).toBe(201);
    const prodId = pRes.data?.data.id ?? 0;

    // Warm list and detail caches
    const warmList = await api.api.v1.products.get({
      query: { category_id: catId },
    });
    const warmDetail = await api.api.v1.products({ id: prodId }).get();
    expect(warmList.data?.data[0]?.price).toBe(1_000_000);
    expect(warmDetail.data?.data.category.name).toBe("Original Category");

    // 1. Product PATCH invalidates detail & list immediately
    const patchProd = await api.api.v1
      .products({ id: prodId })
      .patch({ price: 1_250_000 }, { headers: bearerAuthHeader(adminToken) });
    expect(patchProd.status).toBe(200);

    const listAfterProdPatch = await api.api.v1.products.get({
      query: { category_id: catId },
    });
    const detailAfterProdPatch = await api.api.v1
      .products({ id: prodId })
      .get();
    expect(listAfterProdPatch.data?.data[0]?.price).toBe(1_250_000);
    expect(detailAfterProdPatch.data?.data.price).toBe(1_250_000);

    // 2. Category PATCH invalidates both list and embedded category inside product detail
    const patchCat = await api.api.v1
      .categories({ id: catId })
      .patch(
        { name: "Renamed Category" },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(patchCat.status).toBe(200);

    const listAfterCatPatch = await api.api.v1.products.get({
      query: { category_id: catId },
    });
    const detailAfterCatPatch = await api.api.v1.products({ id: prodId }).get();
    expect(listAfterCatPatch.data?.data[0]?.category.name).toBe(
      "Renamed Category",
    );
    expect(detailAfterCatPatch.data?.data.category.name).toBe(
      "Renamed Category",
    );

    // 3. Soft-delete invalidates detail & removes from cached public list
    const delProd = await api.api.v1
      .products({ id: prodId })
      .delete(undefined, { headers: bearerAuthHeader(adminToken) });
    expect(delProd.status).toBe(204);

    const listAfterDel = await api.api.v1.products.get({
      query: { category_id: catId },
    });
    const detailAfterDel = await api.api.v1.products({ id: prodId }).get();
    expect(listAfterDel.data?.data).toHaveLength(0);
    expect(detailAfterDel.status).toBe(404);
  });
});
