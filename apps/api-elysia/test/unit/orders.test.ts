import { describe, expect, it } from "bun:test";
import { hashPassword } from "../../src/auth/password";
import { createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

describe("Order checkout transaction & order read routes (unit)", () => {
  it("supports cart and direct checkout, computes tax/shipping/coupon atomically, decrements stock, and restricts order reads to owner/admin", async () => {
    const bundle = createTestAppBundle({ shippingFlatIdr: 15_000 });
    const api = createTestClient(bundle.app);

    const now = new Date();
    const admin = bundle.users.seedUser({
      name: "Order Admin",
      email: "admin@example.com",
      phone: null,
      passwordHash: await hashPassword("AdminHorseBattery1!"),
      role: "admin",
      active: true,
      addresses: [],
      createdAt: now,
      updatedAt: now,
    });
    bundle.tokenStore.setUser({ id: admin.id, role: "admin", active: true });
    const adminToken = await bundle.jwt.signAccessToken({
      userId: admin.id,
      role: "admin",
      sid: "admin-sid",
    });

    const regBuyer = await api.api.v1.auth.register.post({
      name: "Budi Santoso",
      email: "budi@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const buyerToken = regBuyer.data?.data.access_token ?? "";
    const buyerHeaders = { authorization: `Bearer ${buyerToken}` };

    const regOther = await api.api.v1.auth.register.post({
      name: "Siti Aminah",
      email: "siti@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const otherHeaders = {
      authorization: `Bearer ${regOther.data?.data.access_token ?? ""}`,
    };

    const cat = await bundle.categories.create({ name: "Phones" });
    const phone = await bundle.products.create({
      title: "Smartphone X200",
      description:
        "Flagship smartphone with OLED screen and 256GB flash storage.",
      price: 3_500_000,
      priceAfterDiscount: 3_200_000,
      quantity: 5,
      categoryId: cat.id,
      colors: ["black", "white"],
    });
    const caseProd = await bundle.products.create({
      title: "Aramid Case",
      description:
        "Ultra-thin aramid fiber protective case with matte grip finish.",
      price: 200_000,
      priceAfterDiscount: null,
      quantity: 3,
      categoryId: cat.id,
      colors: [],
    });

    const coupon = await bundle.coupons.create({
      code: "HEMAT10",
      type: "percent",
      value: 10,
      minPurchase: 100_000,
      maxDiscount: 200_000,
      quota: 5,
      perUserLimit: 1,
      startsAt: new Date(Date.now() - 60_000),
      expiresAt: new Date(Date.now() + 86_400_000),
    });

    // Cart empty -> 400 VALIDATION_ERROR
    const emptyCartCheckout = await api.api.v1.orders.post(
      {
        shipping_address: {
          recipient: "Budi Santoso",
          phone: "081234567890",
          street: "Jl. Contoh No. 1",
          city: "Bandung",
          postal_code: "40123",
          country: "ID",
        },
      },
      { headers: { ...buyerHeaders, "idempotency-key": "ord-empty-1" } },
    );
    expect(emptyCartCheckout.status).toBe(400);

    // Save default address for buyer via PATCH /users/me
    const patchAddr = await api.api.v1.users.me.patch(
      {
        addresses: [
          {
            recipient: "Budi Santoso",
            phone: "081234567890",
            street: "Jl. Contoh No. 1",
            city: "Bandung",
            postal_code: "40123",
            country: "ID",
            is_default: true,
          },
        ],
      },
      { headers: buyerHeaders },
    );
    expect(patchAddr.status).toBe(200);

    // Cart checkout using default address + coupon
    await api.api.v1.cart.items.post(
      { product_id: phone.id, quantity: 1, color: "black" },
      { headers: buyerHeaders },
    );
    const cartOrder = await api.api.v1.orders.post(
      { coupon_code: coupon.code },
      { headers: { ...buyerHeaders, "idempotency-key": "ord-cart-1" } },
    );
    expect(cartOrder.status).toBe(201);
    // subtotal=3,200,000, discount=min(320k, 200k)=200,000, net=3,000,000, tax=60,000, ship=15,000 -> 3,075,000
    expect(cartOrder.data?.data.subtotal).toBe(3_200_000);
    expect(cartOrder.data?.data.discount).toBe(200_000);
    expect(cartOrder.data?.data.tax).toBe(60_000);
    expect(cartOrder.data?.data.shipping_price).toBe(15_000);
    expect(cartOrder.data?.data.total).toBe(3_075_000);
    expect(cartOrder.data?.data.status).toBe("pending");
    expect(cartOrder.data?.data.payment_status).toBe("pending");

    // Cart cleared and product stock decremented
    const cartAfter = await api.api.v1.cart.get({ headers: buyerHeaders });
    expect(cartAfter.data?.data.items).toEqual([]);
    const phoneAfter = await bundle.products.findById(phone.id);
    expect(phoneAfter?.quantity).toBe(4);
    expect(phoneAfter?.sold).toBe(1);

    // Reusing same single-use coupon fails with 409 COUPON_INVALID without consuming stock
    const reusedCouponOrder = await api.api.v1.orders.post(
      {
        items: [{ product_id: caseProd.id, quantity: 1 }],
        coupon_code: "HEMAT10",
      },
      { headers: { ...buyerHeaders, "idempotency-key": "ord-reuse-cpn" } },
    );
    expect(reusedCouponOrder.status).toBe(409);
    expect((await bundle.products.findById(caseProd.id))?.quantity).toBe(3);

    // Direct checkout across two items where 2nd fails stock -> zero partial decrements
    const partialFail = await api.api.v1.orders.post(
      {
        items: [
          { product_id: caseProd.id, quantity: 2 },
          { product_id: phone.id, quantity: 99 },
        ],
      },
      { headers: { ...buyerHeaders, "idempotency-key": "ord-partial-fail" } },
    );
    expect(partialFail.status).toBe(409);
    expect((await bundle.products.findById(caseProd.id))?.quantity).toBe(3);

    // Direct checkout succeeds
    const directOrder = await api.api.v1.orders.post(
      {
        items: [
          { product_id: caseProd.id, quantity: 2 },
          { product_id: phone.id, quantity: 1, color: "white" },
        ],
      },
      { headers: { ...buyerHeaders, "idempotency-key": "ord-direct-1" } },
    );
    expect(directOrder.status).toBe(201);
    const orderId = directOrder.data?.data.id ?? 0;

    // List own orders
    const listRes = await api.api.v1.orders.get({
      query: { page: 1, limit: 10 },
      headers: buyerHeaders,
    });
    expect(listRes.status).toBe(200);
    expect(listRes.data?.meta.total).toBe(2);

    // Non-owner cannot view order (404), owner and admin can (200)
    const otherGet = await api.api.v1
      .orders({ id: orderId })
      .get({ headers: otherHeaders });
    expect(otherGet.status).toBe(404);

    const ownerGet = await api.api.v1
      .orders({ id: orderId })
      .get({ headers: buyerHeaders });
    expect(ownerGet.status).toBe(200);
    expect(ownerGet.data?.data.items.length).toBe(2);

    const adminGet = await api.api.v1
      .orders({ id: orderId })
      .get({ headers: { authorization: `Bearer ${adminToken}` } });
    expect(adminGet.status).toBe(200);
    expect(adminGet.data?.data.id).toBe(orderId);
  });
});
