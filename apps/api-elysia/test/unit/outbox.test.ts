import { describe, expect, it } from "bun:test";
import Stripe from "stripe";
import { createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

const SECRET = "whsec_unit_outbox_secret_123456";

describe("Transactional outbox events (unit)", () => {
  it("records pending outbox rows on checkout, payment confirmation, and refund without emitting on duplicates or rollbacks", async () => {
    const bundle = createTestAppBundle({ stripeWebhookSecret: SECRET });
    const api = createTestClient(bundle.app);
    const stripe = new Stripe("sk_test_signing_only");

    const reg = await api.api.v1.auth.register.post({
      name: "Outbox Buyer",
      email: "outbox-buyer@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const headers = {
      authorization: `Bearer ${reg.data?.data.access_token ?? ""}`,
    };

    const cat = await bundle.categories.create({ name: "Outbox Gear" });
    const prod = await bundle.products.create({
      title: "Outbox Microphone",
      description:
        "Cardioid condenser microphone with USB interface and shock mount.",
      price: 1_200_000,
      quantity: 2,
      categoryId: cat.id,
      colors: [],
    });

    const address = {
      recipient: "Outbox Buyer",
      phone: "081234567890",
      street: "Jl. Cihampelas 88",
      city: "Bandung",
      postal_code: "40131",
      country: "ID",
    };

    // Failed checkout (insufficient stock) emits zero outbox rows
    const failedOrder = await api.api.v1.orders.post(
      {
        items: [{ product_id: prod.id, quantity: 99 }],
        shipping_address: address,
      },
      { headers: { ...headers, "idempotency-key": "ob-fail-1" } },
    );
    expect(failedOrder.status).toBe(409);
    expect(bundle.outboxStore.listAll().length).toBe(0);

    // Successful checkout emits email.order_created
    const okOrder = await api.api.v1.orders.post(
      {
        items: [{ product_id: prod.id, quantity: 1 }],
        shipping_address: address,
      },
      { headers: { ...headers, "idempotency-key": "ob-ok-1" } },
    );
    expect(okOrder.status).toBe(201);
    const orderId = okOrder.data?.data.id ?? 0;
    const sessionId = okOrder.data?.data.payment.session_id ?? "";
    const total = okOrder.data?.data.total ?? 0;

    expect(bundle.outboxStore.listAll().map((e) => e.topic)).toEqual([
      "email.order_created",
    ]);

    // Webhook checkout.session.completed emits email.order_paid once (not on replay)
    const paidRaw = JSON.stringify({
      id: "evt_ob_paid_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: sessionId,
          payment_status: "paid",
          payment_intent: "pi_ob_1",
          currency: "idr",
          amount_total: total * 100,
          metadata: { order_id: String(orderId) },
        },
      },
    });
    const paidSig = await stripe.webhooks.generateTestHeaderStringAsync({
      payload: paidRaw,
      secret: SECRET,
    });

    for (let i = 0; i < 2; i++) {
      const res = await bundle.app.handle(
        new Request("http://localhost/api/v1/webhooks/stripe", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "stripe-signature": paidSig,
          },
          body: paidRaw,
        }),
      );
      expect(res.status).toBe(200);
    }

    expect(bundle.outboxStore.listAll().map((e) => e.topic)).toEqual([
      "email.order_created",
      "email.order_paid",
    ]);

    // Refund webhook emits email.order_refunded
    const refundRaw = JSON.stringify({
      id: "evt_ob_refund_1",
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_ob_1",
          payment_intent: "pi_ob_1",
          currency: "idr",
        },
      },
    });
    const refundSig = await stripe.webhooks.generateTestHeaderStringAsync({
      payload: refundRaw,
      secret: SECRET,
    });
    const refundRes = await bundle.app.handle(
      new Request("http://localhost/api/v1/webhooks/stripe", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "stripe-signature": refundSig,
        },
        body: refundRaw,
      }),
    );
    expect(refundRes.status).toBe(200);
    expect(bundle.outboxStore.listAll().map((e) => e.topic)).toEqual([
      "email.order_created",
      "email.order_paid",
      "email.order_refunded",
    ]);
  });
});
