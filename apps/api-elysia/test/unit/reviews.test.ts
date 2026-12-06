import { describe, expect, it } from "bun:test";
import Stripe from "stripe";
import { hashPassword } from "../../src/auth/password";
import { createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

const SECRET = "whsec_unit_reviews_secret_123456";

describe("Verified purchase product reviews and rating aggregates (unit)", () => {
  it("enforces delivered order ownership, single review per order_item, owner-only edits, and recalculates product ratings", async () => {
    const bundle = createTestAppBundle({ stripeWebhookSecret: SECRET });
    const api = createTestClient(bundle.app);
    const stripe = new Stripe("sk_test_signing_only");

    const now = new Date();
    const admin = bundle.users.seedUser({
      name: "Review Admin",
      email: "rev-admin@example.com",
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
        sid: "rev-admin-sid",
      })}`,
    };

    const buyerReg = await api.api.v1.auth.register.post({
      name: "Budi Reviewer",
      email: "budi-rev@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const buyerHeaders = {
      authorization: `Bearer ${buyerReg.data?.data.access_token ?? ""}`,
    };

    const otherReg = await api.api.v1.auth.register.post({
      name: "Other User",
      email: "other-rev@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const otherHeaders = {
      authorization: `Bearer ${otherReg.data?.data.access_token ?? ""}`,
    };

    const cat = await bundle.categories.create({ name: "Audio" });
    const prodA = await bundle.products.create({
      title: "Reference DAC",
      description:
        "Desktop USB balanced digital-to-analog converter with XLR outs.",
      price: 2_500_000,
      quantity: 10,
      categoryId: cat.id,
      colors: [],
    });
    const prodB = await bundle.products.create({
      title: "XLR Cable",
      description:
        "Shielded studio XLR balanced interconnect cable pair 2 meters.",
      price: 200_000,
      quantity: 10,
      categoryId: cat.id,
      colors: [],
    });

    const address = {
      recipient: "Budi Reviewer",
      phone: "081234567890",
      street: "Jl. Merdeka 1",
      city: "Bandung",
      postal_code: "40111",
      country: "ID",
    };

    const checkout = await api.api.v1.orders.post(
      {
        items: [
          { product_id: prodA.id, quantity: 1 },
          { product_id: prodB.id, quantity: 1 },
        ],
        shipping_address: address,
      },
      { headers: { ...buyerHeaders, "idempotency-key": "rev-ord-1" } },
    );
    const orderId = checkout.data?.data.id ?? 0;
    const sessionId = checkout.data?.data.payment.session_id ?? "";
    const total = checkout.data?.data.total ?? 0;

    const orderDetail = await api.api.v1
      .orders({ id: orderId })
      .get({ headers: buyerHeaders });
    const itemAId =
      orderDetail.data?.data.items.find((i) => i.product_id === prodA.id)?.id ??
      0;

    // Review blocked while order is pending (422)
    const pendingReview = await api.api.v1
      .products({ id: prodA.id })
      .reviews.post(
        { order_item_id: itemAId, rating: 5, comment: "Bagus sekali" },
        { headers: buyerHeaders },
      );
    expect(pendingReview.status).toBe(422);

    // Pay and deliver order
    const paidPayload = JSON.stringify({
      id: "evt_rev_paid_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: sessionId,
          payment_status: "paid",
          payment_intent: "pi_rev_1",
          currency: "idr",
          amount_total: total * 100,
          metadata: { order_id: String(orderId) },
        },
      },
    });
    const sig = await stripe.webhooks.generateTestHeaderStringAsync({
      payload: paidPayload,
      secret: SECRET,
    });
    await bundle.app.handle(
      new Request("http://localhost/api/v1/webhooks/stripe", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "stripe-signature": sig,
        },
        body: paidPayload,
      }),
    );

    for (const st of ["processing", "shipped", "delivered"] as const) {
      await api.api.v1
        .orders({ id: orderId })
        .status.patch({ status: st }, { headers: adminHeaders });
    }

    // Wrong user -> 404, wrong product -> 400
    const nonBuyerReview = await api.api.v1
      .products({ id: prodA.id })
      .reviews.post(
        { order_item_id: itemAId, rating: 5 },
        { headers: otherHeaders },
      );
    expect(nonBuyerReview.status).toBe(404);

    const wrongProductReview = await api.api.v1
      .products({ id: prodB.id })
      .reviews.post(
        { order_item_id: itemAId, rating: 5 },
        { headers: buyerHeaders },
      );
    expect(wrongProductReview.status).toBe(400);

    // Buyer creates review -> 201 and product aggregate updated
    const created = await api.api.v1
      .products({ id: prodA.id })
      .reviews.post(
        { order_item_id: itemAId, rating: 5, comment: "Suara jernih." },
        { headers: buyerHeaders },
      );
    expect(created.status).toBe(201);
    const reviewId = created.data?.data.id ?? 0;

    let prodState = await bundle.products.findById(prodA.id);
    expect(prodState?.ratingsAverage).toBe(5);
    expect(prodState?.ratingsQuantity).toBe(1);

    // Duplicate review for same order_item_id -> 409 CONFLICT
    const dupReview = await api.api.v1
      .products({ id: prodA.id })
      .reviews.post(
        { order_item_id: itemAId, rating: 4 },
        { headers: buyerHeaders },
      );
    expect(dupReview.status).toBe(409);

    // Public list returns review without exposing email
    const listRes = await api.api.v1
      .products({ id: prodA.id })
      .reviews.get({ query: { page: 1, limit: 10 } });
    expect(listRes.status).toBe(200);
    expect(listRes.data?.data[0]?.user_name).toBe("Budi Reviewer");
    expect(Object.keys(listRes.data?.data[0] ?? {})).not.toContain("email");

    // Non-owner and admin cannot PATCH another user's review -> 403
    const adminPatch = await api.api.v1
      .reviews({ id: reviewId })
      .patch({ rating: 2 }, { headers: adminHeaders });
    expect(adminPatch.status).toBe(403);

    // Owner updates rating -> aggregate recalculates
    const ownerPatch = await api.api.v1
      .reviews({ id: reviewId })
      .patch({ rating: 3 }, { headers: buyerHeaders });
    expect(ownerPatch.status).toBe(200);
    prodState = await bundle.products.findById(prodA.id);
    expect(prodState?.ratingsAverage).toBe(3);
    expect(prodState?.ratingsQuantity).toBe(1);

    // Admin (or owner) deletes review -> rating stats reset to null / 0
    const adminDel = await api.api.v1
      .reviews({ id: reviewId })
      .delete(undefined, { headers: adminHeaders });
    expect(adminDel.status).toBe(204);
    prodState = await bundle.products.findById(prodA.id);
    expect(prodState?.ratingsAverage).toBeNull();
    expect(prodState?.ratingsQuantity).toBe(0);
  });
});
