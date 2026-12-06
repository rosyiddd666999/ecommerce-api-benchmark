import { describe, expect, it } from "bun:test";
import Stripe from "stripe";
import { hashPassword } from "../../src/auth/password";
import { createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

const SECRET = "whsec_unit_status_machine_123456";

describe("Order status machine and cancellation restock (unit)", () => {
  it("cancels pending orders with stock restock, rejects non-pending cancel, enforces admin status transitions, and blocks invalid jumps with 422", async () => {
    const bundle = createTestAppBundle({ stripeWebhookSecret: SECRET });
    const api = createTestClient(bundle.app);
    const stripe = new Stripe("sk_test_signing_only");

    const now = new Date();
    const admin = bundle.users.seedUser({
      name: "Status Admin",
      email: "status-admin@example.com",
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
        sid: "st-admin-sid",
      })}`,
    };

    const buyerReg = await api.api.v1.auth.register.post({
      name: "Status Buyer",
      email: "status-buyer@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const buyerHeaders = {
      authorization: `Bearer ${buyerReg.data?.data.access_token ?? ""}`,
    };

    const otherReg = await api.api.v1.auth.register.post({
      name: "Status Other",
      email: "status-other@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const otherHeaders = {
      authorization: `Bearer ${otherReg.data?.data.access_token ?? ""}`,
    };

    const cat = await bundle.categories.create({ name: "Desks" });
    const desk = await bundle.products.create({
      title: "Standing Desk",
      description: "Dual-motor electric height-adjustable standing desk frame.",
      price: 3_000_000,
      quantity: 10,
      categoryId: cat.id,
      colors: [],
    });

    const address = {
      recipient: "Status Buyer",
      phone: "081234567890",
      street: "Jl. Sukajadi 5",
      city: "Bandung",
      postal_code: "40161",
      country: "ID",
    };

    // Order 1: Pending -> Customer cancels -> stock restored + outbox emitted
    const order1 = await api.api.v1.orders.post(
      {
        items: [{ product_id: desk.id, quantity: 3 }],
        shipping_address: address,
      },
      { headers: { ...buyerHeaders, "idempotency-key": "st-cancel-1" } },
    );
    const order1Id = order1.data?.data.id ?? 0;
    expect((await bundle.products.findById(desk.id))?.quantity).toBe(7);

    // Non-owner cannot cancel -> 404
    const crossCancel = await api.api.v1
      .orders({ id: order1Id })
      .cancel.post(undefined, { headers: otherHeaders });
    expect(crossCancel.status).toBe(404);

    // Customer cancels pending order -> 200 cancelled + stock restored
    const cancelRes = await api.api.v1
      .orders({ id: order1Id })
      .cancel.post(undefined, { headers: buyerHeaders });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.data?.data.status).toBe("cancelled");
    expect((await bundle.products.findById(desk.id))?.quantity).toBe(10);
    expect((await bundle.products.findById(desk.id))?.sold).toBe(0);
    expect(bundle.outboxStore.listAll().map((e) => e.topic)).toEqual([
      "email.order_created",
      "email.order_cancelled",
    ]);

    // Cancelling already-cancelled order -> 422 UNPROCESSABLE
    const doubleCancel = await api.api.v1
      .orders({ id: order1Id })
      .cancel.post(undefined, { headers: buyerHeaders });
    expect(doubleCancel.status).toBe(422);

    // Order 2: Checkout -> cannot advance pending->processing directly -> mark paid via webhook -> step through processing->shipped->delivered
    const order2 = await api.api.v1.orders.post(
      {
        items: [{ product_id: desk.id, quantity: 2 }],
        shipping_address: address,
      },
      { headers: { ...buyerHeaders, "idempotency-key": "st-flow-2" } },
    );
    const order2Id = order2.data?.data.id ?? 0;
    const sessionId = order2.data?.data.payment.session_id ?? "";
    const total = order2.data?.data.total ?? 0;

    // Customer forbidden from PATCH /orders/:id/status -> 403
    const custPatch = await api.api.v1
      .orders({ id: order2Id })
      .status.patch({ status: "processing" }, { headers: buyerHeaders });
    expect(custPatch.status).toBe(403);

    // Admin cannot transition pending -> processing directly -> 422
    const pendingToProc = await api.api.v1
      .orders({ id: order2Id })
      .status.patch({ status: "processing" }, { headers: adminHeaders });
    expect(pendingToProc.status).toBe(422);

    // Pay via signed webhook
    const paidBody = JSON.stringify({
      id: "evt_st_paid_2",
      type: "checkout.session.completed",
      data: {
        object: {
          id: sessionId,
          payment_status: "paid",
          payment_intent: "pi_st_2",
          currency: "idr",
          amount_total: total * 100,
          metadata: { order_id: String(order2Id) },
        },
      },
    });
    const paidSig = await stripe.webhooks.generateTestHeaderStringAsync({
      payload: paidBody,
      secret: SECRET,
    });
    const whRes = await bundle.app.handle(
      new Request("http://localhost/api/v1/webhooks/stripe", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "stripe-signature": paidSig,
        },
        body: paidBody,
      }),
    );
    expect(whRes.status).toBe(200);

    // Cannot cancel paid order -> 422
    const cancelPaid = await api.api.v1
      .orders({ id: order2Id })
      .cancel.post(undefined, { headers: buyerHeaders });
    expect(cancelPaid.status).toBe(422);

    // Cannot skip processing -> delivered -> 422
    const skipStep = await api.api.v1
      .orders({ id: order2Id })
      .status.patch({ status: "delivered" }, { headers: adminHeaders });
    expect(skipStep.status).toBe(422);

    // Valid progression: paid -> processing -> shipped -> delivered
    const procRes = await api.api.v1
      .orders({ id: order2Id })
      .status.patch({ status: "processing" }, { headers: adminHeaders });
    expect(procRes.status).toBe(200);
    expect(procRes.data?.data.status).toBe("processing");

    const shipRes = await api.api.v1
      .orders({ id: order2Id })
      .status.patch({ status: "shipped" }, { headers: adminHeaders });
    expect(shipRes.status).toBe(200);
    expect(shipRes.data?.data.status).toBe("shipped");

    const delivRes = await api.api.v1
      .orders({ id: order2Id })
      .status.patch({ status: "delivered" }, { headers: adminHeaders });
    expect(delivRes.status).toBe(200);
    expect(delivRes.data?.data.status).toBe("delivered");
    expect(
      bundle.orders.findByIdInternal(order2Id)?.deliveredAt,
    ).not.toBeNull();

    // Cannot regress delivered -> shipped -> 422
    const regressRes = await api.api.v1
      .orders({ id: order2Id })
      .status.patch({ status: "shipped" }, { headers: adminHeaders });
    expect(regressRes.status).toBe(422);
  });
});
