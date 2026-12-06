import { describe, expect, it } from "bun:test";
import type { PaymentGateway } from "../../src/commerce/payment-gateway";
import { createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

describe("Checkout Idempotency-Key canonical hashing and replay (unit)", () => {
  it("requires Idempotency-Key, replays identical cart/direct payloads without duplicate side effects, isolates per user, and returns 409 on payload mismatch", async () => {
    let gatewayCalls = 0;
    const trackingGateway: PaymentGateway = {
      provider: "mock",
      createCheckoutSession: async (input) => {
        gatewayCalls++;
        return {
          provider: "mock",
          session_id: `cs_mock_${input.orderId}_${gatewayCalls}`,
          checkout_url: `http://localhost:3001/checkout/mock?session_id=cs_mock_${input.orderId}_${gatewayCalls}`,
        };
      },
      buildCheckoutMetadata: (orderId, sessionId) => ({
        provider: "mock",
        session_id: sessionId ?? `cs_mock_${orderId}`,
        checkout_url: `http://localhost:3001/checkout/mock?session_id=${sessionId ?? `cs_mock_${orderId}`}`,
      }),
    };

    const bundle = createTestAppBundle({ paymentGateway: trackingGateway });
    const api = createTestClient(bundle.app);

    const regA = await api.api.v1.auth.register.post({
      name: "Idem User A",
      email: "idem-a@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const headersA = {
      authorization: `Bearer ${regA.data?.data.access_token ?? ""}`,
    };

    const regB = await api.api.v1.auth.register.post({
      name: "Idem User B",
      email: "idem-b@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const headersB = {
      authorization: `Bearer ${regB.data?.data.access_token ?? ""}`,
    };

    const cat = await bundle.categories.create({ name: "Idem Gear" });
    const prod = await bundle.products.create({
      title: "Idem Camera",
      description:
        "Mirrorless compact camera body with 24MP CMOS sensor and lens mount.",
      price: 5_000_000,
      quantity: 10,
      categoryId: cat.id,
      colors: [],
    });

    const address = {
      recipient: "Idem User",
      phone: "081234567890",
      street: "Jl. Dago 100",
      city: "Bandung",
      postal_code: "40135",
      country: "ID",
    };

    // Missing Idempotency-Key rejected cleanly with 400 VALIDATION_ERROR
    const missingKey = await api.api.v1.orders.post(
      {
        items: [{ product_id: prod.id, quantity: 1 }],
        shipping_address: address,
      },
      { headers: headersA },
    );
    expect(missingKey.status).toBe(400);

    // First request creates order & invokes payment gateway once
    const first = await api.api.v1.orders.post(
      {
        items: [{ product_id: prod.id, quantity: 2 }],
        shipping_address: address,
      },
      { headers: { ...headersA, "idempotency-key": "key-same-1" } },
    );
    expect(first.status).toBe(201);
    expect(gatewayCalls).toBe(1);
    expect((await bundle.products.findById(prod.id))?.quantity).toBe(8);

    // Replay with identical payload (and insignificant whitespace differences) returns same order & skips gateway
    const replay = await api.api.v1.orders.post(
      {
        items: [{ product_id: prod.id, quantity: 2 }],
        shipping_address: { ...address, city: " Bandung " },
      },
      { headers: { ...headersA, "idempotency-key": "key-same-1" } },
    );
    expect(replay.status).toBe(201);
    expect(replay.data?.data.id).toBe(first.data?.data.id);
    expect(replay.data?.data.payment.session_id).toBe(
      first.data?.data.payment.session_id,
    );
    expect(gatewayCalls).toBe(1);
    expect((await bundle.products.findById(prod.id))?.quantity).toBe(8);

    // Reusing key with different quantity triggers 409 IDEMPOTENCY_CONFLICT
    const conflict = await api.api.v1.orders.post(
      {
        items: [{ product_id: prod.id, quantity: 3 }],
        shipping_address: address,
      },
      { headers: { ...headersA, "idempotency-key": "key-same-1" } },
    );
    expect(conflict.status).toBe(409);

    // Same key used by User B succeeds independently
    const userBOrder = await api.api.v1.orders.post(
      {
        items: [{ product_id: prod.id, quantity: 1 }],
        shipping_address: address,
      },
      { headers: { ...headersB, "idempotency-key": "key-same-1" } },
    );
    expect(userBOrder.status).toBe(201);
    expect(userBOrder.data?.data.id).not.toBe(first.data?.data.id);
    expect((await bundle.products.findById(prod.id))?.quantity).toBe(7);

    // Cart checkout replay AFTER cart was cleared on first call still returns original order
    await api.api.v1.cart.items.post(
      { product_id: prod.id, quantity: 1 },
      { headers: headersA },
    );
    const cartFirst = await api.api.v1.orders.post(
      { shipping_address: address },
      { headers: { ...headersA, "idempotency-key": "cart-retry-key" } },
    );
    expect(cartFirst.status).toBe(201);
    expect(
      (await bundle.carts.getCart(regA.data?.data.user.id ?? 0)).items,
    ).toEqual([]);

    const cartReplay = await api.api.v1.orders.post(
      { shipping_address: address },
      { headers: { ...headersA, "idempotency-key": "cart-retry-key" } },
    );
    expect(cartReplay.status).toBe(201);
    expect(cartReplay.data?.data.id).toBe(cartFirst.data?.data.id);
    expect((await bundle.products.findById(prod.id))?.quantity).toBe(6);
  });
});
