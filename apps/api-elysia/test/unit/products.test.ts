import { describe, expect, it } from "bun:test";
import { hashPassword } from "../../src/auth/password";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

async function setupProductUnitApp() {
  const bundle = createTestAppBundle();
  const admin = bundle.users.seedUser({
    name: "Prod Admin",
    email: "prod-admin@example.com",
    phone: null,
    passwordHash: await hashPassword("AdminHorseBattery1!"),
    role: "admin",
    active: true,
    addresses: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  bundle.tokenStore.setUser({ id: admin.id, role: "admin", active: true });

  const customer = bundle.users.seedUser({
    name: "Prod Customer",
    email: "prod-cust@example.com",
    phone: null,
    passwordHash: await hashPassword("CustHorseBattery1!"),
    role: "customer",
    active: true,
    addresses: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  bundle.tokenStore.setUser({
    id: customer.id,
    role: "customer",
    active: true,
  });

  const adminToken = await bundle.jwt.signAccessToken({
    userId: admin.id,
    role: "admin",
    sid: "prod-adm-sid",
  });
  const customerToken = await bundle.jwt.signAccessToken({
    userId: customer.id,
    role: "customer",
    sid: "prod-cust-sid",
  });

  const catA = await bundle.categories.create({ name: "Audio" });
  const catB = await bundle.categories.create({ name: "Laptop" });

  return {
    ...bundle,
    api: createTestClient(bundle.app),
    adminToken,
    customerToken,
    catA,
    catB,
  };
}

describe("Product CRUD, pagination, filtering, and sorting (unit)", () => {
  it("enforces admin RBAC, validation rules, unique slugs, filtering, sorting, and soft delete", async () => {
    const { api, app, adminToken, customerToken, catA, catB } =
      await setupProductUnitApp();

    // Customer cannot create products
    const custCreate = await api.api.v1.products.post(
      {
        title: "Forbidden Product",
        description: "A long enough description for testing RBAC guards.",
        price: 100_000,
        quantity: 10,
        category_id: catA.id,
      },
      { headers: bearerAuthHeader(customerToken) },
    );
    expect(custCreate.status).toBe(403);

    // Non-existent category returns 404
    const missingCat = await api.api.v1.products.post(
      {
        title: "Missing Category Item",
        description: "A long enough description for testing missing category.",
        price: 100_000,
        quantity: 10,
        category_id: 99999,
      },
      { headers: bearerAuthHeader(adminToken) },
    );
    expect(missingCat.status).toBe(404);

    // price_after_discount > price returns 400 VALIDATION_ERROR
    const badDiscount = await api.api.v1.products.post(
      {
        title: "Invalid Discount Item",
        description: "A long enough description for testing invalid discount.",
        price: 100_000,
        price_after_discount: 120_000,
        quantity: 10,
        category_id: catA.id,
      },
      { headers: bearerAuthHeader(adminToken) },
    );
    expect(badDiscount.status).toBe(400);

    // Create 3 products across 2 categories with colliding titles for slug suffix check
    const p1 = await api.api.v1.products.post(
      {
        title: "Studio Monitor Pro",
        description: "Reference nearfield studio monitor with balanced sound.",
        price: 2_500_000,
        price_after_discount: 2_200_000,
        quantity: 15,
        category_id: catA.id,
        colors: ["black", "white"],
      },
      { headers: bearerAuthHeader(adminToken) },
    );
    expect(p1.status).toBe(201);
    expect(p1.data?.data.slug).toBe("studio-monitor-pro");
    expect(p1.data?.data.sold).toBe(0);
    expect(p1.data?.data.category.name).toBe("Audio");

    const p2 = await api.api.v1.products.post(
      {
        title: "Studio Monitor Pro",
        description: "Second revision reference studio monitor for mixing.",
        price: 3_500_000,
        quantity: 5,
        category_id: catA.id,
      },
      { headers: bearerAuthHeader(adminToken) },
    );
    expect(p2.status).toBe(201);
    expect(p2.data?.data.slug).toBe("studio-monitor-pro-2");

    const p3 = await api.api.v1.products.post(
      {
        title: "Workstation Laptop 16",
        description: "High memory laptop workstation for backend builds.",
        price: 12_000_000,
        quantity: 8,
        category_id: catB.id,
      },
      { headers: bearerAuthHeader(adminToken) },
    );
    expect(p3.status).toBe(201);

    // Filter by category_id + price range + sort=price + pagination
    const listFiltered = await api.api.v1.products.get({
      query: {
        category_id: catA.id,
        min_price: 2_000_000,
        max_price: 4_000_000,
        sort: "-price",
        page: 1,
        limit: 1,
      },
    });
    expect(listFiltered.status).toBe(200);
    expect(listFiltered.data?.data).toHaveLength(1);
    expect(listFiltered.data?.data[0]?.id).toBe(p2.data?.data.id);
    expect(listFiltered.data?.meta).toEqual({
      page: 1,
      limit: 1,
      total: 2,
      total_pages: 2,
    });

    // Invalid min_price > max_price & invalid sort return 400
    const badRange = await app.handle(
      new Request(
        "http://localhost/api/v1/products?min_price=500&max_price=100",
      ),
    );
    expect(badRange.status).toBe(400);

    const badSort = await app.handle(
      new Request("http://localhost/api/v1/products?sort=sold"),
    );
    expect(badSort.status).toBe(400);

    // Update validates price_after_discount against existing/new price
    const p1Id = p1.data?.data.id ?? 0;
    const badUpdate = await api.api.v1.products({ id: p1Id }).patch(
      { price: 1_000_000 }, // existing price_after_discount=2_200_000 would exceed price
      { headers: bearerAuthHeader(adminToken) },
    );
    expect(badUpdate.status).toBe(400);

    // Soft-delete hides product from public reads, still visible to admin
    const delRes = await api.api.v1
      .products({ id: p1Id })
      .delete(undefined, { headers: bearerAuthHeader(adminToken) });
    expect(delRes.status).toBe(204);

    const publicGetDeleted = await api.api.v1.products({ id: p1Id }).get();
    expect(publicGetDeleted.status).toBe(404);

    const adminGetDeleted = await api.api.v1
      .products({ id: p1Id })
      .get({ headers: bearerAuthHeader(adminToken) });
    expect(adminGetDeleted.status).toBe(200);
    expect(adminGetDeleted.data?.data.active).toBe(false);
  });
});
