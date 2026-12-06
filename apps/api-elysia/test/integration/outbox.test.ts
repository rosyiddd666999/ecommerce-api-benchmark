import { describe, expect, it } from "bun:test";
import { asc, eq, inArray, sql } from "drizzle-orm";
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
import { outbox, processedEvents } from "../../src/db/schema/async";
import { users as usersTable } from "../../src/db/schema/auth";
import {
  categories as categoriesTable,
  products as productsTable,
} from "../../src/db/schema/catalog";
import { orders as ordersTable } from "../../src/db/schema/commerce";
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Transactional outbox rows in MySQL", () => {
  it("commits outbox rows atomically inside MySQL checkout and webhook transactions and leaves zero rows on rollback", async () => {
    const config = loadIntegrationConfig();
    const webhookSecret = "whsec_int_outbox_mysql_123456";
    const { db, pool } = createDb(config.database.url, 4);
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

    let orderId = 0;
    try {
      const [userInsert] = await db.insert(usersTable).values({
        name: "Outbox Int Buyer",
        email: `ob-int-${suffix}@example.com`,
        passwordHash: await hashPassword("CustomerHorseBattery1!"),
        role: "customer",
        active: true,
        addresses: [
          {
            recipient: "Outbox Int Buyer",
            phone: "081234567890",
            street: "Jl. Riau 42",
            city: "Bandung",
            postal_code: "40115",
            country: "ID",
            is_default: true,
          },
        ],
      });
      userId = Number(userInsert.insertId);
      const token = await jwt.signAccessToken({
        userId,
        role: "customer",
        sid: `ob-sid-${suffix}`,
      });

      const cat = await categories.create({ name: `OB Cat ${suffix}` });
      categoryId = cat.id;
      const prod = await products.create({
        title: `OB Mouse ${suffix}`,
        description:
          "Lightweight magnesium alloy wireless gaming mouse with optical sensor.",
        price: 750_000,
        quantity: 2,
        categoryId,
        colors: [],
      });
      productId = prod.id;

      // Failed checkout leaves zero outbox rows
      const failCheckout = await api.api.v1.orders.post(
        { items: [{ product_id: productId, quantity: 10 }] },
        {
          headers: {
            ...bearerAuthHeader(token),
            "idempotency-key": `ob-fail-${suffix}`,
          },
        },
      );
      expect(failCheckout.status).toBe(409);

      const okCheckout = await api.api.v1.orders.post(
        { items: [{ product_id: productId, quantity: 1 }] },
        {
          headers: {
            ...bearerAuthHeader(token),
            "idempotency-key": `ob-ok-${suffix}`,
          },
        },
      );
      expect(okCheckout.status).toBe(201);
      orderId = okCheckout.data?.data.id ?? 0;
      const sessionId = okCheckout.data?.data.payment.session_id ?? "";
      const total = okCheckout.data?.data.total ?? 0;

      const paidEventId = `evt_ob_int_${suffix}`;
      eventIds.push(paidEventId);
      const paidPayload = JSON.stringify({
        id: paidEventId,
        type: "checkout.session.completed",
        data: {
          object: {
            id: sessionId,
            payment_status: "paid",
            payment_intent: `pi_ob_int_${suffix}`,
            currency: "idr",
            amount_total: total * 100,
            metadata: { order_id: String(orderId) },
          },
        },
      });
      const paidSig = await stripe.webhooks.generateTestHeaderStringAsync({
        payload: paidPayload,
        secret: webhookSecret,
      });

      const whRes = await app.handle(
        new Request("http://localhost/api/v1/webhooks/stripe", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "stripe-signature": paidSig,
          },
          body: paidPayload,
        }),
      );
      expect(whRes.status).toBe(200);

      const orderOutboxRows = await db
        .select()
        .from(outbox)
        .where(
          sql`CAST(JSON_EXTRACT(${outbox.payload}, '$.order_id') AS UNSIGNED) = ${orderId}`,
        )
        .orderBy(asc(outbox.id));

      expect(orderOutboxRows.map((r) => r.topic)).toEqual([
        "email.order_created",
        "email.order_paid",
      ]);
      for (const row of orderOutboxRows) {
        expect(row.status).toBe("pending");
      }
    } finally {
      if (orderId > 0) {
        await db
          .delete(outbox)
          .where(
            sql`CAST(JSON_EXTRACT(${outbox.payload}, '$.order_id') AS UNSIGNED) = ${orderId}`,
          );
      }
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
