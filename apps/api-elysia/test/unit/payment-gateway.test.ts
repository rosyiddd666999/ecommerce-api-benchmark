import { describe, expect, it } from "bun:test";
import {
  createPaymentGateway,
  MockPaymentProvider,
  type PaymentGateway,
  StripePaymentProvider,
} from "../../src/commerce/payment-gateway";
import { createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

describe("PaymentGateway adapter & compensation (unit)", () => {
  it("selects mock vs stripe provider cleanly and formats Stripe IDR Checkout Session params", async () => {
    const mockGateway = createPaymentGateway(
      {
        provider: "mock",
        shippingFlatIdr: 15_000,
        stripeSecretKey: "",
        stripeWebhookSecret: "",
        stripeSuccessUrl: "http://localhost:3001/success",
        stripeCancelUrl: "http://localhost:3001/cancel",
      },
      "http://localhost:3001",
    );
    expect(mockGateway).toBeInstanceOf(MockPaymentProvider);

    const mockSession = await mockGateway.createCheckoutSession({
      orderId: 42,
      userId: 7,
      amountIdr: 250_000,
      items: [{ title: "Cable", quantity: 1, unitAmountIdr: 235_000 }],
      discountIdr: 0,
      taxIdr: 4_700,
      shippingIdr: 15_000,
    });
    expect(mockSession.provider).toBe("mock");
    expect(mockSession.session_id).toContain("cs_mock_42_");
    expect(mockSession.checkout_url).toContain(
      "http://localhost:3001/checkout/mock",
    );

    const capturedParams: unknown[] = [];
    const stripeProvider = new StripePaymentProvider({
      secretKey: "sk_test_fake",
      successUrl: "https://shop.example.com/success",
      cancelUrl: "https://shop.example.com/cancel",
      client: {
        checkout: {
          sessions: {
            create: async (params) => {
              capturedParams.push(params);
              return {
                id: "cs_test_stripe_99",
                url: "https://checkout.stripe.com/pay/cs_test_stripe_99",
              };
            },
          },
        },
      },
    });

    const stripeSession = await stripeProvider.createCheckoutSession({
      orderId: 99,
      userId: 5,
      amountIdr: 3_279_000,
      customerEmail: "buyer@example.com",
      items: [
        { title: "Phone", quantity: 1, unitAmountIdr: 3_200_000 },
        { title: "Case", quantity: 1, unitAmountIdr: 0 },
      ],
      discountIdr: 0,
      taxIdr: 64_000,
      shippingIdr: 15_000,
    });

    expect(stripeSession).toEqual({
      provider: "stripe",
      session_id: "cs_test_stripe_99",
      checkout_url: "https://checkout.stripe.com/pay/cs_test_stripe_99",
    });
    const sent = capturedParams[0] as {
      line_items: Array<{
        price_data: { currency: string; unit_amount: number };
      }>;
      metadata: Record<string, string>;
      payment_intent_data: { metadata: Record<string, string> };
    };
    expect(sent.line_items[0]?.price_data.currency).toBe("idr");
    expect(sent.line_items[0]?.price_data.unit_amount).toBe(3_279_000 * 100);
    expect(sent.metadata).toEqual({
      order_id: "99",
      user_id: "5",
      total_idr: "3279000",
    });
    expect(sent.payment_intent_data.metadata).toEqual({
      order_id: "99",
      user_id: "5",
      total_idr: "3279000",
    });
  });

  it("runs compensating cancellation and restores stock + sold count when payment initialization fails", async () => {
    const failingGateway: PaymentGateway = {
      provider: "stripe",
      createCheckoutSession: async () => {
        throw new Error("Stripe API timeout");
      },
      buildCheckoutMetadata: (orderId, sessionId) => ({
        provider: "stripe",
        session_id: sessionId ?? "",
        checkout_url: `https://checkout.stripe.com/pay/${orderId}`,
      }),
    };

    const bundle = createTestAppBundle({ paymentGateway: failingGateway });
    const api = createTestClient(bundle.app);

    const reg = await api.api.v1.auth.register.post({
      name: "Comp Buyer",
      email: "comp@example.com",
      password: "CorrectHorseBatteryStaple1!",
    });
    const token = reg.data?.data.access_token ?? "";
    const headers = { authorization: `Bearer ${token}` };

    const cat = await bundle.categories.create({ name: "Storage" });
    const prod = await bundle.products.create({
      title: "NVMe SSD 1TB",
      description: "PCIe Gen4 high-speed NVMe solid state drive 1TB capacity.",
      price: 1_500_000,
      quantity: 4,
      categoryId: cat.id,
      colors: [],
    });

    const checkoutRes = await api.api.v1.orders.post(
      {
        items: [{ product_id: prod.id, quantity: 3 }],
        shipping_address: {
          recipient: "Comp Buyer",
          phone: "081234567890",
          street: "Jl. Asia Afrika 5",
          city: "Bandung",
          postal_code: "40111",
          country: "ID",
        },
      },
      { headers: { ...headers, "idempotency-key": "pay-fail-1" } },
    );

    expect(checkoutRes.status).toBe(503);

    // Stock and sold count must be restored cleanly
    const prodAfter = await bundle.products.findById(prod.id);
    expect(prodAfter?.quantity).toBe(4);
    expect(prodAfter?.sold).toBe(0);

    // Order must be persisted as cancelled + failed
    const ordersList = await api.api.v1.orders.get({
      query: {},
      headers,
    });
    expect(ordersList.status).toBe(200);
    expect(ordersList.data?.data[0]?.status).toBe("cancelled");
    expect(ordersList.data?.data[0]?.payment_status).toBe("failed");
  });
});
