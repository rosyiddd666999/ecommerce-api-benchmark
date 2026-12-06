import { describe, expect, it } from "bun:test";
import Stripe from "stripe";
import { createApp } from "../../src/app";
import { createJwtService } from "../../src/auth/jwt";
import {
  createAuthTokenService,
  MemoryRefreshTokenStore,
} from "../../src/auth/token-service";
import { MemoryCategoryRepository } from "../../src/catalog/category-repository";
import { MemoryProductRepository } from "../../src/catalog/product-repository";
import { MemoryCartRepository } from "../../src/commerce/cart-repository";
import { MemoryUserRepository } from "../../src/users/repository";

describe("Integration: Stripe webhook verification over live TCP HTTP", () => {
  it("verifies raw HTTP POST bytes without pre-parsing JSON corruption", async () => {
    const secret = "whsec_live_tcp_test_secret_123456";
    const users = new MemoryUserRepository();
    const tokenStore = new MemoryRefreshTokenStore();
    const categories = new MemoryCategoryRepository(() => false);
    const products = new MemoryProductRepository(categories);
    const jwt = createJwtService({
      accessSecret: "integration-access-secret-32-chars",
      accessTtl: "15m",
    });

    const app = createApp({
      auth: {
        users,
        jwt,
        tokenService: createAuthTokenService({
          jwt,
          store: tokenStore,
          refreshTtl: "7d",
        }),
        cookie: { secure: false, maxAgeSeconds: 604_800 },
      },
      catalog: {
        categories,
        products,
        publicAssetBaseUrl: "http://localhost:9000/ecommerce",
      },
      commerce: {
        carts: new MemoryCartRepository(products),
        stripeWebhookSecret: secret,
      },
    }).listen(0);

    try {
      const port = app.server?.port;
      expect(port).toBeGreaterThan(0);

      const stripe = new Stripe("sk_test_signing_only");
      const rawBody =
        '{\n  "id": "evt_tcp_1",\n  "type": "payment_intent.succeeded",\n  "data": { "object": { "id": "pi_tcp_1", "amount_received": 5000000 } }\n}';
      const sig = await stripe.webhooks.generateTestHeaderStringAsync({
        payload: rawBody,
        secret,
      });

      const okRes = await fetch(
        `http://127.0.0.1:${port}/api/v1/webhooks/stripe`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json; charset=utf-8",
            "stripe-signature": sig,
          },
          body: rawBody,
        },
      );
      expect(okRes.status).toBe(200);
      const okData = (await okRes.json()) as {
        data: { received: boolean; event_id: string };
      };
      expect(okData.data.received).toBe(true);
      expect(okData.data.event_id).toBe("evt_tcp_1");

      // Re-serialized compact JSON must fail signature check
      const compactRes = await fetch(
        `http://127.0.0.1:${port}/api/v1/webhooks/stripe`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "stripe-signature": sig,
          },
          body: JSON.stringify(JSON.parse(rawBody)),
        },
      );
      expect(compactRes.status).toBe(400);
    } finally {
      await app.stop();
    }
  });
});
