import { describe, expect, it } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import Stripe from "stripe";
import { createApp } from "../../src/app";
import { createJwtService } from "../../src/auth/jwt";
import { hashPassword } from "../../src/auth/password";
import {
  createAuthTokenService,
  MySqlRefreshTokenStore,
} from "../../src/auth/token-service";
import { MySqlCategoryRepository } from "../../src/catalog/category-repository";
import { MySqlProductRepository } from "../../src/catalog/product-repository";
import { MySqlCartRepository } from "../../src/commerce/cart-repository";
import { MySqlCouponRepository } from "../../src/commerce/coupon-repository";
import { MySqlOrderRepository } from "../../src/commerce/order-repository";
import { MySqlWebhookEventProcessor } from "../../src/commerce/webhook-processor";
import { createDb } from "../../src/db";
import { processedEvents } from "../../src/db/schema/async";
import { users as usersTable } from "../../src/db/schema/auth";
import {
  categories as categoriesTable,
  products as productsTable,
} from "../../src/db/schema/catalog";
import { orders as ordersTable } from "../../src/db/schema/commerce";
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Stripe processed_events idempotency against MySQL", () => {
  it("records unique event_id once under concurrent replay and transitions MySQL order status atomically", async () => {
    const config = loadIntegrationConfig();
    const webhookSecret = "whsec_integration_mysql_secret_123456";
    const { db, pool } = createDb(config.database.url, 6);
    const jwt = createJwtService({
      accessSecret: config.auth.jwtAccessSecret,
      accessTtl: config.auth.jwtAccessTtl,
    });
    const tokenService = createAuthTokenService({
      jwt,
      store: new MySqlRefreshTokenStore(db),
      refreshTtl: config.auth.jwtRefreshTtl,
    });
    const users = new MySqlUserRepository(db);
    const categories = new MySqlCategoryRepository(db);
    const products = new MySqlProductRepository(db);
    const carts = new MySqlCartRepository(db);
    const coupons = new MySqlCouponRepository(db);
    const orders = new MySqlOrderRepository(db);

    const app = createApp({
      auth: {
        users,
        jwt,
        tokenService,
        cookie: {
          secure: false,
          maxAgeSeconds: tokenService.refreshTtlSeconds,
        },
      },
      catalog: {
        categories,
        products,
        publicAssetBaseUrl: config.s3.publicUrl,
      },
      commerce: {
        carts,
        coupons,
        orders,
        stripeWebhookSecret: webhookSecret,
        webhookProcessor: new MySqlWebhookEventProcessor(db),
        shippingFlatIdr: config.payments.shippingFlatIdr,
      },
    });
    const api = createTestClient(app);
    const stripe = new Stripe("sk_test_signing_only");

    const suffix = crypto.randomUUID().slice(0, 8);
    let userId = 0;
    let categoryId = 0;
    let productId = 0;
    const eventIds: string[] = [];

    try {
      const [userInsert] = await db.insert(usersTable).values({
        name: "WH Integration Buyer",
        email: `wh-int-${suffix}@example.com`,
        passwordHash: await hashPassword("CustomerHorseBattery1!"),
        role: "customer",
        active: true,
        addresses: [
          {
            recipient: "WH Integration Buyer",
            phone: "081234567890",
            street: "Jl. Sukajadi 10",
            city: "Bandung",
            postal_code: "40161",
            country: "ID",
            is_default: true,
          },
        ],
      });
      userId = Number(userInsert.insertId);
      const token = await jwt.signAccessToken({
        userId,
        role: "customer",
        sid: `wh-sid-${suffix}`,
      });

      const cat = await categories.create({ name: `WH Cat ${suffix}` });
      categoryId = cat.id;
      const prod = await products.create({
        title: `WH Headset ${suffix}`,
        description:
          "Wireless low-latency gaming headset with detachable microphone.",
        price: 900_000,
        quantity: 10,
        categoryId,
        colors: [],
      });
      productId = prod.id;

      const orderRes = await api.api.v1.orders.post(
        { items: [{ product_id: productId, quantity: 2 }] },
        {
          headers: {
            ...bearerAuthHeader(token),
            "idempotency-key": `wh-order-${suffix}`,
          },
        },
      );
      expect(orderRes.status).toBe(201);
      const orderId = orderRes.data?.data.id ?? 0;
      const sessionId = orderRes.data?.data.payment.session_id ?? "";
      const totalIdr = orderRes.data?.data.total ?? 0;

      const paidEventId = `evt_int_paid_${suffix}`;
      eventIds.push(paidEventId);
      const payload = JSON.stringify({
        id: paidEventId,
        type: "checkout.session.completed",
        data: {
          object: {
            id: sessionId,
            payment_status: "paid",
            payment_intent: `pi_int_${suffix}`,
            currency: "idr",
            amount_total: totalIdr * 100,
            metadata: { order_id: String(orderId) },
          },
        },
      });
      const sig = await stripe.webhooks.generateTestHeaderStringAsync({
        payload,
        secret: webhookSecret,
      });

      // Deliver 4 identical signed events concurrently -> exactly one processed, others duplicate=true
      const replies = await Promise.all(
        Array.from({ length: 4 }, () =>
          app.handle(
            new Request("http://localhost/api/v1/webhooks/stripe", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "stripe-signature": sig,
              },
              body: payload,
            }),
          ),
        ),
      );
      const payloads = (await Promise.all(
        replies.map((r) => r.json()),
      )) as Array<{
        data: { duplicate: boolean };
      }>;
      for (const r of replies) {
        expect(r.status).toBe(200);
      }
      expect(payloads.filter((p) => !p.data.duplicate).length).toBe(1);
      expect(payloads.filter((p) => p.data.duplicate).length).toBe(3);

      const [storedOrder] = await db
        .select()
        .from(ordersTable)
        .where(eq(ordersTable.id, orderId))
        .limit(1);
      expect(storedOrder?.status).toBe("paid");
      expect(storedOrder?.paymentStatus).toBe("paid");
      expect(storedOrder?.paidAt).not.toBeNull();
    } finally {
      if (eventIds.length > 0) {
        await db
          .delete(processedEvents)
          .where(inArray(processedEvents.eventId, eventIds));
      }
      if (userId > 0) {
        await db.delete(ordersTable).where(eq(ordersTable.userId, userId));
        await db.delete(usersTable).where(eq(usersTable.id, userId));
      }
      if (productId > 0) {
        await db.delete(productsTable).where(eq(productsTable.id, productId));
      }
      if (categoryId > 0) {
        await db
          .delete(categoriesTable)
          .where(eq(categoriesTable.id, categoryId));
      }
      await pool.end();
    }
  });
});
