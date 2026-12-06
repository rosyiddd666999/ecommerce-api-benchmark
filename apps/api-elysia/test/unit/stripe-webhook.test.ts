import { describe, expect, it } from "bun:test";
import { Writable } from "node:stream";
import Stripe from "stripe";
import type { VerifiedStripeEvent } from "../../src/commerce/stripe-webhook";
import { createTestAppBundle } from "../helpers/test-app";

const TEST_WEBHOOK_SECRET = "whsec_unit_test_stripe_secret_key_123456";

describe("Stripe webhook raw body signature verification (unit)", () => {
  it("verifies authentic Stripe-Signature over UTF-8 raw body, rejects tampered/expired/missing signatures, and logs event metadata without PII", async () => {
    const loggedLines: string[] = [];
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        loggedLines.push(chunk.toString());
        callback();
      },
    });

    const receivedEvents: VerifiedStripeEvent[] = [];
    const bundle = createTestAppBundle({
      stripeWebhookSecret: TEST_WEBHOOK_SECRET,
      loggerOptions: { enabled: true, level: "info", destination },
      webhookProcessor: {
        async processStripeEvent(event) {
          receivedEvents.push(event);
          return { duplicate: false };
        },
      },
    });

    const stripe = new Stripe("sk_test_signing_only");
    const payload = JSON.stringify({
      id: "evt_valid_utf8_1",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_123",
          payment_status: "paid",
          customer_email: "pii-secret@example.com",
          metadata: { order_id: "1", note: "Café Nusantara — Bandung" },
        },
      },
    });

    const validSignature = await stripe.webhooks.generateTestHeaderStringAsync({
      payload,
      secret: TEST_WEBHOOK_SECRET,
    });

    // 1. Valid signature with charset=utf-8 passes and preserves UTF-8 bytes verbatim
    const okRes = await bundle.app.handle(
      new Request("http://localhost/api/v1/webhooks/stripe", {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=utf-8",
          "stripe-signature": validSignature,
        },
        body: payload,
      }),
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      data: { received: boolean; event_id: string; duplicate: boolean };
    };
    expect(okJson.data).toEqual({
      received: true,
      event_id: "evt_valid_utf8_1",
      duplicate: false,
    });
    expect(receivedEvents.length).toBe(1);

    // Log must contain event_id and event_type, never PII email/address
    const joinedLogs = loggedLines.join("\n");
    expect(joinedLogs).toContain("evt_valid_utf8_1");
    expect(joinedLogs).toContain("checkout.session.completed");
    expect(joinedLogs).not.toContain("pii-secret@example.com");

    // 2. Tampered body with original signature fails with 400 VALIDATION_ERROR
    const tamperedPayload = payload.replace("cs_test_123", "cs_test_999");
    const tamperedRes = await bundle.app.handle(
      new Request("http://localhost/api/v1/webhooks/stripe", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "stripe-signature": validSignature,
        },
        body: tamperedPayload,
      }),
    );
    expect(tamperedRes.status).toBe(400);

    // 3. Missing Stripe-Signature rejected cleanly
    const missingSigRes = await bundle.app.handle(
      new Request("http://localhost/api/v1/webhooks/stripe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      }),
    );
    expect(missingSigRes.status).toBe(400);

    // 4. Timestamp older than 5-minute tolerance (300s) rejected cleanly
    const staleTimestamp = Math.floor(Date.now() / 1000) - 600;
    const staleSignature = await stripe.webhooks.generateTestHeaderStringAsync({
      payload,
      secret: TEST_WEBHOOK_SECRET,
      timestamp: staleTimestamp,
    });
    const staleRes = await bundle.app.handle(
      new Request("http://localhost/api/v1/webhooks/stripe", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "stripe-signature": staleSignature,
        },
        body: payload,
      }),
    );
    expect(staleRes.status).toBe(400);
    expect(receivedEvents.length).toBe(1);
  });
});
