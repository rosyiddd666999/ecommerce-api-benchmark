import { describe, expect, it } from "bun:test";
import Stripe from "stripe";
import { createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

const WEBHOOK_SECRET = "whsec_unit_processed_events_123456";

async function postSignedWebhook(
  app: ReturnType<typeof createTestAppBundle>["app"],
  stripe: Stripe,
  eventPayload: Record<string, unknown>,
) {
  const raw = JSON.stringify(eventPayload);
  const sig = await stripe.webhooks.generateTestHeaderStringAsync({
    payload: raw,
    secret: WEBHOOK_SECRET,
  });
  const res = await app.handle(
    new Request("http://localhost/api/v1/webhooks/stripe", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": sig,
      },
      body: raw,
    }),
  );
  return {
    status: res.status,
    json: (await res.json()) as {
      data?: { received: boolean; event_id: string; duplicate: boolean };
      error?: { code: string };
    },
  };
}

describe("Idempotent Stripe webhook event processing (unit)", () => {
  it("handles checkout.session.completed, duplicate replay, payment_intent.payment_failed, charge.refunded, and amount mismatch", async () => {
    const bundle = createTestAppBundle({ stripeWebhookSecret: WEBHOOK_SECRET });
    const api = createTestClient(bundle.app);
    const stripe = new Stripe("sk_test_signing_only");

    const reg = await api.api.v1.auth.register.post({
      name: "Webhook Buyer",
      email: "wh-buyer@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const headers = {
      authorization: `Bearer ${reg.data?.data.access_token ?? ""}`,
    };

    const cat = await bundle.categories.create({ name: "Webhook Cat" });
    const prod = await bundle.products.create({
      title: "USB-C Hub",
      description:
        "Aluminum USB-C multiport adapter with HDMI 4K60 and 100W PD.",
      price: 500_000,
      quantity: 10,
      categoryId: cat.id,
      colors: [],
    });

    const address = {
      recipient: "Webhook Buyer",
      phone: "081234567890",
      street: "Jl. Asia Afrika 20",
      city: "Bandung",
      postal_code: "40111",
      country: "ID",
    };

    const orderRes = await api.api.v1.orders.post(
      {
        items: [{ product_id: prod.id, quantity: 2 }],
        shipping_address: address,
      },
      { headers: { ...headers, "idempotency-key": "wh-order-1" } },
    );
    expect(orderRes.status).toBe(201);
    const orderId = orderRes.data?.data.id ?? 0;
    const sessionId = orderRes.data?.data.payment.session_id ?? "";
    const orderTotal = orderRes.data?.data.total ?? 0;

    // 1. Amount mismatch rejected (400) and order stays pending (not paid or marked processed)
    const mismatchRes = await postSignedWebhook(bundle.app, stripe, {
      id: "evt_mismatch_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: sessionId,
          payment_status: "paid",
          currency: "idr",
          amount_total: 100, // Wrong!
          metadata: { order_id: String(orderId) },
        },
      },
    });
    expect(mismatchRes.status).toBe(400);
    expect(bundle.orders.findByIdInternal(orderId)?.status).toBe("pending");

    // 2. checkout.session.completed with payment_status = "unpaid" keeps order pending
    const unpaidRes = await postSignedWebhook(bundle.app, stripe, {
      id: "evt_unpaid_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: sessionId,
          payment_status: "unpaid",
          currency: "idr",
          amount_total: orderTotal * 100,
          metadata: { order_id: String(orderId) },
        },
      },
    });
    expect(unpaidRes.status).toBe(200);
    expect(bundle.orders.findByIdInternal(orderId)?.status).toBe("pending");

    // 3. Valid paid checkout.session.completed marks paid & sets paid_at
    const paidRes = await postSignedWebhook(bundle.app, stripe, {
      id: "evt_paid_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: sessionId,
          payment_status: "paid",
          payment_intent: "pi_paid_1",
          currency: "idr",
          amount_total: orderTotal * 100,
          metadata: { order_id: String(orderId) },
        },
      },
    });
    expect(paidRes.status).toBe(200);
    expect(paidRes.json.data?.duplicate).toBe(false);
    const paidOrder = bundle.orders.findByIdInternal(orderId);
    expect(paidOrder?.status).toBe("paid");
    expect(paidOrder?.paymentStatus).toBe("paid");
    expect(paidOrder?.paidAt).not.toBeNull();

    // 4. Duplicate replay returns 200 duplicate=true without re-mutating
    const replayRes = await postSignedWebhook(bundle.app, stripe, {
      id: "evt_paid_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: sessionId,
          payment_status: "paid",
          payment_intent: "pi_paid_1",
          currency: "idr",
          amount_total: orderTotal * 100,
          metadata: { order_id: String(orderId) },
        },
      },
    });
    expect(replayRes.status).toBe(200);
    expect(replayRes.json.data?.duplicate).toBe(true);

    // 5. charge.refunded marks refunded without restoring stock
    const refundRes = await postSignedWebhook(bundle.app, stripe, {
      id: "evt_refund_1",
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_1",
          payment_intent: "pi_paid_1",
          currency: "idr",
        },
      },
    });
    expect(refundRes.status).toBe(200);
    expect(bundle.orders.findByIdInternal(orderId)?.status).toBe("refunded");
    expect(bundle.orders.findByIdInternal(orderId)?.paymentStatus).toBe(
      "refunded",
    );
    expect((await bundle.products.findById(prod.id))?.quantity).toBe(8);

    // 6. Second order tests payment_intent.payment_failed keeping status="pending"
    const order2 = await api.api.v1.orders.post(
      {
        items: [{ product_id: prod.id, quantity: 1 }],
        shipping_address: address,
      },
      { headers: { ...headers, "idempotency-key": "wh-order-2" } },
    );
    const order2Id = order2.data?.data.id ?? 0;
    const failedRes = await postSignedWebhook(bundle.app, stripe, {
      id: "evt_failed_1",
      type: "payment_intent.payment_failed",
      data: {
        object: {
          id: "pi_failed_2",
          metadata: { order_id: String(order2Id) },
        },
      },
    });
    expect(failedRes.status).toBe(200);
    const failedOrder = bundle.orders.findByIdInternal(order2Id);
    expect(failedOrder?.status).toBe("pending");
    expect(failedOrder?.paymentStatus).toBe("failed");
  });
});
