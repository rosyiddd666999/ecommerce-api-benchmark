import { describe, expect, it } from "bun:test";
import { hashPassword } from "../../src/auth/password";
import { buildProductImageObjectKey } from "../../src/media/storage";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

describe("Product image presign flow (unit)", () => {
  it("validates object key generation safely", () => {
    const key = buildProductImageObjectKey(42, "image/webp", "cover.webp");
    expect(key).toMatch(/^products\/42\/[0-9a-f-]+\.webp$/);

    const jpgKey = buildProductImageObjectKey(42, "image/jpeg", "photo.jpeg");
    expect(jpgKey).toMatch(/^products\/42\/[0-9a-f-]+\.jpeg$/);

    expect(() =>
      buildProductImageObjectKey(42, "image/png", "../secret.png"),
    ).toThrow();
  });

  it("enforces admin RBAC, product existence, content_type allowlist, and returns presigned PUT payload", async () => {
    const bundle = createTestAppBundle();
    const admin = bundle.users.seedUser({
      name: "Media Admin",
      email: "media-admin@example.com",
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
      name: "Media Customer",
      email: "media-cust@example.com",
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
      sid: "adm-media-1",
    });
    const customerToken = await bundle.jwt.signAccessToken({
      userId: customer.id,
      role: "customer",
      sid: "cust-media-1",
    });

    const cat = await bundle.categories.create({ name: "Cameras" });
    const prod = await bundle.products.create({
      title: "Mirrorless Camera",
      description: "Compact full-frame mirrorless camera body for creators.",
      price: 15_000_000,
      quantity: 5,
      categoryId: cat.id,
    });

    const api = createTestClient(bundle.app);

    // Customer rejected with 403
    const custRes = await api.api.v1
      .products({ id: prod.id })
      .images.presign.post(
        { content_type: "image/webp", file_name: "cover.webp" },
        { headers: bearerAuthHeader(customerToken) },
      );
    expect(custRes.status).toBe(403);

    // Non-image content_type rejected with 400 VALIDATION_ERROR
    const badTypeRes = await bundle.app.handle(
      new Request(
        `http://localhost/api/v1/products/${prod.id}/images/presign`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...bearerAuthHeader(adminToken),
          },
          body: JSON.stringify({
            content_type: "application/pdf",
            file_name: "manual.pdf",
          }),
        },
      ),
    );
    expect(badTypeRes.status).toBe(400);

    // Missing product rejected with 404
    const missingProdRes = await api.api.v1
      .products({ id: 99999 })
      .images.presign.post(
        { content_type: "image/png", file_name: "cover.png" },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(missingProdRes.status).toBe(404);

    // Valid presign returns 200 with canonical object_key and PUT method
    const okRes = await api.api.v1
      .products({ id: prod.id })
      .images.presign.post(
        { content_type: "image/webp", file_name: "cover.webp" },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(okRes.status).toBe(200);
    expect(okRes.data?.data.method).toBe("PUT");
    expect(okRes.data?.data.expires_in).toBe(900);
    expect(okRes.data?.data.object_key).toMatch(
      new RegExp(`^products/${prod.id}/[0-9a-f-]+\\.webp$`),
    );
    expect(okRes.data?.data.upload_url).toContain(
      okRes.data?.data.object_key ?? "",
    );
  });
});
