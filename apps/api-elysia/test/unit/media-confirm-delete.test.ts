import { describe, expect, it } from "bun:test";
import { hashPassword } from "../../src/auth/password";
import { MAX_IMAGE_UPLOAD_BYTES } from "../../src/media/storage";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

async function setupMediaConfirmApp() {
  const bundle = createTestAppBundle();
  const admin = bundle.users.seedUser({
    name: "Confirm Admin",
    email: "confirm-admin@example.com",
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
    sid: "adm-confirm-1",
  });

  const cat = await bundle.categories.create({ name: "Accessories" });
  const prod = await bundle.products.create({
    title: "USB-C Dock",
    description: "Aluminum multiport USB-C hub with 4K HDMI output.",
    price: 650_000,
    quantity: 12,
    categoryId: cat.id,
  });

  return {
    ...bundle,
    api: createTestClient(bundle.app),
    adminToken,
    productId: prod.id,
  };
}

describe("Product image confirm and remove endpoints (unit)", () => {
  it("confirms valid cover and up to 5 gallery images, rejects 6th gallery, and deletes invalid storage uploads", async () => {
    const { api, mediaStorage, adminToken, productId } =
      await setupMediaConfirmApp();

    // Warm detail cache before attaching image
    const warmBefore = await api.api.v1.products({ id: productId }).get();
    expect(warmBefore.data?.data.image_cover_url).toBeNull();

    // 1. Missing object rejected
    const missingObj = await api.api.v1
      .products({ id: productId })
      .images.confirm.post(
        { object_key: `products/${productId}/missing.webp`, kind: "cover" },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(missingObj.status).toBe(400);

    // 2. Wrong product prefix rejected
    const wrongPrefix = await api.api.v1
      .products({ id: productId })
      .images.confirm.post(
        { object_key: `products/${productId + 99}/cover.webp`, kind: "cover" },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(wrongPrefix.status).toBe(400);

    // 3. Invalid content-type object is deleted from storage on rejection
    const badTypeKey = `products/${productId}/bad.svg`;
    mediaStorage.putMockObject(badTypeKey, {
      size: 1024,
      type: "image/svg+xml",
    });
    const badTypeRes = await api.api.v1
      .products({ id: productId })
      .images.confirm.post(
        { object_key: badTypeKey, kind: "cover" },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(badTypeRes.status).toBe(400);
    expect(await mediaStorage.statObject(badTypeKey)).toBeNull();

    // 4. Oversized (> 5 MB) object is deleted from storage on rejection
    const bigKey = `products/${productId}/huge.webp`;
    mediaStorage.putMockObject(bigKey, {
      size: MAX_IMAGE_UPLOAD_BYTES + 1,
      type: "image/webp",
    });
    const bigRes = await api.api.v1
      .products({ id: productId })
      .images.confirm.post(
        { object_key: bigKey, kind: "cover" },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(bigRes.status).toBe(400);
    expect(await mediaStorage.statObject(bigKey)).toBeNull();

    // 5. Valid cover confirm updates product and invalidates detail cache
    const coverKey = `products/${productId}/cover.webp`;
    mediaStorage.putMockObject(coverKey, { size: 4096, type: "image/webp" });
    const confirmCover = await api.api.v1
      .products({ id: productId })
      .images.confirm.post(
        { object_key: coverKey, kind: "cover" },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(confirmCover.status).toBe(200);
    expect(confirmCover.data?.data.image_cover_url).toBe(
      `http://localhost:9000/ecommerce/${coverKey}`,
    );

    const detailAfterCover = await api.api.v1.products({ id: productId }).get();
    expect(detailAfterCover.data?.data.image_cover_url).toBe(
      `http://localhost:9000/ecommerce/${coverKey}`,
    );

    // 6. Gallery allows max 5 unique images, 6th rejected with 400
    for (let i = 1; i <= 5; i++) {
      const gKey = `products/${productId}/gallery-${i}.png`;
      mediaStorage.putMockObject(gKey, { size: 2048, type: "image/png" });
      const gRes = await api.api.v1
        .products({ id: productId })
        .images.confirm.post(
          { object_key: gKey, kind: "gallery" },
          { headers: bearerAuthHeader(adminToken) },
        );
      expect(gRes.status).toBe(200);
    }

    const g6Key = `products/${productId}/gallery-6.png`;
    mediaStorage.putMockObject(g6Key, { size: 2048, type: "image/png" });
    const g6Res = await api.api.v1
      .products({ id: productId })
      .images.confirm.post(
        { object_key: g6Key, kind: "gallery" },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(g6Res.status).toBe(400);

    // 7. DELETE detaches cover & gallery key from product without deleting storage object
    const delCover = await api.api.v1
      .products({ id: productId })
      .images.delete(
        { object_key: coverKey },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(delCover.status).toBe(200);
    expect(delCover.data?.data.image_cover_url).toBeNull();
    expect(await mediaStorage.statObject(coverKey)).not.toBeNull();

    const delGallery1 = await api.api.v1
      .products({ id: productId })
      .images.delete(
        { object_key: `products/${productId}/gallery-1.png` },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(delGallery1.status).toBe(200);
    expect(delGallery1.data?.data.images).toHaveLength(4);

    // Unknown object key returns 404
    const delMissing = await api.api.v1
      .products({ id: productId })
      .images.delete(
        { object_key: `products/${productId}/not-attached.png` },
        { headers: bearerAuthHeader(adminToken) },
      );
    expect(delMissing.status).toBe(404);
  });
});
