import { describe, expect, it } from "bun:test";
import { hashPassword } from "../../src/auth/password";
import { createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

async function issueUserWithRole(
  bundle: ReturnType<typeof createTestAppBundle>,
  email: string,
  role: "admin" | "customer",
) {
  const now = new Date();
  const created = bundle.users.seedUser({
    name: role === "admin" ? "Coupon Admin" : "Coupon Buyer",
    email,
    phone: null,
    passwordHash: await hashPassword("CorrectHorseBattery1!"),
    role,
    active: true,
    addresses: [],
    createdAt: now,
    updatedAt: now,
  });
  bundle.tokenStore.setUser({ id: created.id, role, active: true });
  const token = await bundle.jwt.signAccessToken({
    userId: created.id,
    role,
    sid: `sid-${email}`,
  });
  return { userId: created.id, token };
}

describe("Coupon CRUD and customer validation routes (unit)", () => {
  it("enforces admin RBAC, date/value bounds, quota/per-user limits, and calculates percent/fixed cart discounts without redeeming", async () => {
    const bundle = createTestAppBundle();
    const api = createTestClient(bundle.app);

    const admin = await issueUserWithRole(bundle, "admin@example.com", "admin");
    const buyer = await issueUserWithRole(
      bundle,
      "buyer@example.com",
      "customer",
    );
    const adminHeaders = { authorization: `Bearer ${admin.token}` };
    const buyerHeaders = { authorization: `Bearer ${buyer.token}` };

    const now = Date.now();
    const startsAt = new Date(now - 60_000).toISOString();
    const expiresAt = new Date(now + 86_400_000).toISOString();

    // Customer cannot access admin CRUD endpoints
    const custCreate = await api.api.v1.coupons.post(
      {
        code: "CUST10",
        type: "percent",
        value: 10,
        starts_at: startsAt,
        expires_at: expiresAt,
      },
      { headers: buyerHeaders },
    );
    expect(custCreate.status).toBe(403);

    const custList = await api.api.v1.coupons.get({
      query: {},
      headers: buyerHeaders,
    });
    expect(custList.status).toBe(403);

    // Percent > 100 rejected
    const badPercent = await api.api.v1.coupons.post(
      {
        code: "OVER150",
        type: "percent",
        value: 150,
        starts_at: startsAt,
        expires_at: expiresAt,
      },
      { headers: adminHeaders },
    );
    expect(badPercent.status).toBe(400);

    // Inverted dates rejected
    const badDates = await api.api.v1.coupons.post(
      {
        code: "BADDATE",
        type: "fixed",
        value: 10_000,
        starts_at: expiresAt,
        expires_at: startsAt,
      },
      { headers: adminHeaders },
    );
    expect(badDates.status).toBe(400);

    // Admin creates percent coupon with max_discount cap and normalized uppercase code
    const createPercent = await api.api.v1.coupons.post(
      {
        code: " hemat10 ",
        type: "percent",
        value: 10,
        min_purchase: 100_000,
        max_discount: 50_000,
        quota: 2,
        per_user_limit: 1,
        starts_at: startsAt,
        expires_at: expiresAt,
      },
      { headers: adminHeaders },
    );
    expect(createPercent.status).toBe(201);
    expect(createPercent.data?.data.code).toBe("HEMAT10");
    const couponId = createPercent.data?.data.id ?? 0;

    // Duplicate code returns 409 CONFLICT
    const dup = await api.api.v1.coupons.post(
      {
        code: "HEMAT10",
        type: "fixed",
        value: 5_000,
        starts_at: startsAt,
        expires_at: expiresAt,
      },
      { headers: adminHeaders },
    );
    expect(dup.status).toBe(409);

    // Seed catalog + buyer cart
    const cat = await bundle.categories.create({ name: "Merch" });
    const cheap = await bundle.products.create({
      title: "Keychain",
      description: "Anodized aluminum keychain with laser engraving.",
      price: 50_000,
      quantity: 10,
      categoryId: cat.id,
      colors: [],
    });
    const pricey = await bundle.products.create({
      title: "Mechanical Keyboard",
      description:
        "Hot-swappable 75 percent aluminum mechanical keyboard in black.",
      price: 1_000_000,
      quantity: 10,
      categoryId: cat.id,
      colors: ["black"],
    });

    // Empty cart validation fails with 409 COUPON_INVALID
    const emptyCartValidate = await api.api.v1.coupons.validate.post(
      { code: "hemat10" },
      { headers: buyerHeaders },
    );
    expect(emptyCartValidate.status).toBe(409);

    // Below min_purchase (50k < 100k) fails with 409 COUPON_INVALID
    await api.api.v1.cart.items.post(
      { product_id: cheap.id, quantity: 1 },
      { headers: buyerHeaders },
    );
    const belowMin = await api.api.v1.coupons.validate.post(
      { code: "HEMAT10" },
      { headers: buyerHeaders },
    );
    expect(belowMin.status).toBe(409);

    // Add keyboard (total 1,050,000) -> 10% = 105,000 capped at max_discount 50,000
    await api.api.v1.cart.items.post(
      { product_id: pricey.id, quantity: 1, color: "black" },
      { headers: buyerHeaders },
    );
    const validPreview = await api.api.v1.coupons.validate.post(
      { code: "hemat10" },
      { headers: buyerHeaders },
    );
    expect(validPreview.status).toBe(200);
    expect(validPreview.data?.data).toEqual({
      code: "HEMAT10",
      discount: 50_000,
      final_total: 1_000_000,
      valid: true,
    });

    // Validating twice does NOT consume per_user_limit
    const secondPreview = await api.api.v1.coupons.validate.post(
      { code: "HEMAT10" },
      { headers: buyerHeaders },
    );
    expect(secondPreview.status).toBe(200);

    // Simulate checkout redemption reaching per_user_limit=1
    bundle.coupons.recordRedemption({
      couponId,
      userId: buyer.userId,
      orderId: 901,
      discount: 50_000,
    });
    const perUserExhausted = await api.api.v1.coupons.validate.post(
      { code: "HEMAT10" },
      { headers: buyerHeaders },
    );
    expect(perUserExhausted.status).toBe(409);

    // Create fixed coupon exceeding subtotal -> discount caps cleanly at subtotal
    const fixedCoupon = await api.api.v1.coupons.post(
      {
        code: "GIANT",
        type: "fixed",
        value: 5_000_000,
        starts_at: startsAt,
        expires_at: expiresAt,
      },
      { headers: adminHeaders },
    );
    expect(fixedCoupon.status).toBe(201);
    const fixedId = fixedCoupon.data?.data.id ?? 0;

    const fixedPreview = await api.api.v1.coupons.validate.post(
      { code: "GIANT" },
      { headers: buyerHeaders },
    );
    expect(fixedPreview.status).toBe(200);
    expect(fixedPreview.data?.data).toEqual({
      code: "GIANT",
      discount: 1_050_000,
      final_total: 0,
      valid: true,
    });

    // Update fixed coupon value and check list pagination
    const updated = await api.api.v1
      .coupons({ id: fixedId })
      .patch({ value: 25_000 }, { headers: adminHeaders });
    expect(updated.status).toBe(200);
    expect(updated.data?.data.value).toBe(25_000);

    const listRes = await api.api.v1.coupons.get({
      query: { page: 1, limit: 10 },
      headers: adminHeaders,
    });
    expect(listRes.status).toBe(200);
    expect(listRes.data?.meta.total).toBe(2);

    // Deactivate coupon -> validation fails with 409
    const deactivated = await api.api.v1
      .coupons({ id: fixedId })
      .delete(undefined, { headers: adminHeaders });
    expect(deactivated.status).toBe(204);

    const afterDeactivate = await api.api.v1.coupons.validate.post(
      { code: "GIANT" },
      { headers: buyerHeaders },
    );
    expect(afterDeactivate.status).toBe(409);
  });
});
