import { describe, expect, it } from "bun:test";
import Stripe from "stripe";
import { hashPassword } from "../../src/auth/password";
import { createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

const WEBHOOK_SECRET = "whsec_m4_e2e_unit_secret_123456";

describe("M4 commerce end-to-end (unit)", () => {
  it("exercises full M4 commerce lifecycle and POST /orders user-scoped rate limiting via Eden Treaty", async () => {
    const bundle = createTestAppBundle({
      stripeWebhookSecret: WEBHOOK_SECRET,
      shippingFlatIdr: 15_000,
      rateLimitConfig: {
        enabled: true,
        windowSeconds: 60,
        limits: { auth: 50, orders: 2, products: 120, api: 300 },
      },
    });
    const api = createTestClient(bundle.app);
    const stripe = new Stripe("sk_test_signing_only");

    const now = new Date();
    const admin = bundle.users.seedUser({
      name: "M4 Admin",
      email: "m4-admin@example.com",
      phone: null,
      passwordHash: await hashPassword("AdminHorseBattery1!"),
      role: "admin",
      active: true,
      addresses: [],
      createdAt: now,
      updatedAt: now,
    });
    bundle.tokenStore.setUser({ id: admin.id, role: "admin", active: true });
    const adminHeaders = {
      authorization: `Bearer ${await bundle.jwt.signAccessToken({
        userId: admin.id,
        role: "admin",
        sid: "m4-admin-sid",
      })}`,
    };

    const buyerReg = await api.api.v1.auth.register.post({
      name: "M4 Buyer",
      email: "m4-buyer@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const buyerHeaders = {
      authorization: `Bearer ${buyerReg.data?.data.access_token ?? ""}`,
    };

    const buyer2Reg = await api.api.v1.auth.register.post({
      name: "M4 Buyer 2",
      email: "m4-buyer2@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const buyer2Headers = {
      authorization: `Bearer ${buyer2Reg.data?.data.access_token ?? ""}`,
    };

    const cat = await bundle.categories.create({ name: "M4 Gadgets" });
    const prod = await bundle.products.create({
      title: "M4 Mechanical Watch",
      description:
        "Automatic stainless steel field watch with sapphire crystal glass.",
      price: 2_000_000,
      priceAfterDiscount: 1_500_000,
      quantity: 20,
      categoryId: cat.id,
      colors: ["black", "silver"],
    });

    await bundle.coupons.create({
      code: "M4SAVE",
      type: "percent",
      value: 10,
      minPurchase: 1_000_000,
      maxDiscount: 200_000,
      quota: 10,
      perUserLimit: 1,
      startsAt: new Date(Date.now() - 60_000),
      expiresAt: new Date(Date.now() + 86_400_000),
      createdBy: admin.id,
    });

    const address = {
      recipient: "M4 Buyer",
      phone: "081234567890",
      street: "Jl. Dipatiukur 35",
      city: "Bandung",
      postal_code: "40132",
      country: "ID",
    };

    // Add to cart -> validate coupon -> cart checkout
    await api.api.v1.cart.items.post(
      { product_id: prod.id, quantity: 1, color: "black" },
      { headers: buyerHeaders },
    );
    const couponCheck = await api.api.v1.coupons.validate.post(
      { code: "m4save" },
      { headers: buyerHeaders },
    );
    expect(couponCheck.status).toBe(200);
    expect(couponCheck.data?.data.discount).toBe(150_000);

    const ord1 = await api.api.v1.orders.post(
      { shipping_address: address, coupon_code: "M4SAVE" },
      { headers: { ...buyerHeaders, "idempotency-key": "m4-unit-1" } },
    );
    expect(ord1.status).toBe(201);
    const ord1Id = ord1.data?.data.id ?? 0;
    const ord1Session = ord1.data?.data.payment.session_id ?? "";
    const ord1Total = ord1.data?.data.total ?? 0;

    // 2nd POST /orders by buyer succeeds, 3rd hits user-scoped rate limit 429
    const ord2 = await api.api.v1.orders.post(
      {
        items: [{ product_id: prod.id, quantity: 1, color: "silver" }],
        shipping_address: address,
      },
      { headers: { ...buyerHeaders, "idempotency-key": "m4-unit-2" } },
    );
    expect(ord2.status).toBe(201);

    const rateLimited = await api.api.v1.orders.post(
      {
        items: [{ product_id: prod.id, quantity: 1, color: "silver" }],
        shipping_address: address,
      },
      { headers: { ...buyerHeaders, "idempotency-key": "m4-unit-3" } },
    );
    expect(rateLimited.status).toBe(429);

    // Buyer 2 still has an independent orders quota
    const buyer2Order = await api.api.v1.orders.post(
      {
        items: [{ product_id: prod.id, quantity: 1, color: "black" }],
        shipping_address: address,
      },
      { headers: { ...buyer2Headers, "idempotency-key": "m4-unit-b2" } },
    );
    expect(buyer2Order.status).toBe(201);

    // Webhook marks ord1 paid -> admin delivers -> buyer reviews
    const whBody = JSON.stringify({
      id: "evt_m4_unit_paid_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: ord1Session,
          payment_status: "paid",
          payment_intent: "pi_m4_unit_1",
          currency: "idr",
          amount_total: ord1Total * 100,
          metadata: { order_id: String(ord1Id) },
        },
      },
    });
    const whSig = await stripe.webhooks.generateTestHeaderStringAsync({
      payload: whBody,
      secret: WEBHOOK_SECRET,
    });
    const whRes = await bundle.app.handle(
      new Request("http://localhost/api/v1/webhooks/stripe", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "stripe-signature": whSig,
        },
        body: whBody,
      }),
    );
    expect(whRes.status).toBe(200);

    for (const status of ["processing", "shipped", "delivered"] as const) {
      const stepRes = await api.api.v1
        .orders({ id: ord1Id })
        .status.patch({ status }, { headers: adminHeaders });
      expect(stepRes.status).toBe(200);
    }

    const ordDetail = await api.api.v1
      .orders({ id: ord1Id })
      .get({ headers: buyerHeaders });
    const itemId = ordDetail.data?.data.items[0]?.id ?? 0;

    const reviewRes = await api.api.v1.products({ id: prod.id }).reviews.post(
      {
        order_item_id: itemId,
        rating: 5,
        comment: "Kualitas jam sangat baik",
      },
      { headers: buyerHeaders },
    );
    expect(reviewRes.status).toBe(201);
    expect((await bundle.products.findById(prod.id))?.ratingsAverage).toBe(5);
    expect(bundle.outboxStore.listAll().map((e) => e.topic)).toContain(
      "email.order_paid",
    );
  });
});
