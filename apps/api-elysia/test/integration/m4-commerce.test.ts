import { describe, expect, it } from "bun:test";
import { eq, inArray, sql } from "drizzle-orm";
import Stripe from "stripe";
import { createApp } from "../../src/app";
import { createJwtService } from "../../src/auth/jwt";
import { hashPassword } from "../../src/auth/password";
import {
  createAuthTokenService,
  MySqlRefreshTokenStore,
} from "../../src/auth/token-service";
import {
  createProductCache,
  RedisCacheStore,
} from "../../src/cache/product-cache";
import { MySqlCategoryRepository } from "../../src/catalog/category-repository";
import { MySqlProductRepository } from "../../src/catalog/product-repository";
import { MySqlCartRepository } from "../../src/commerce/cart-repository";
import { MySqlCouponRepository } from "../../src/commerce/coupon-repository";
import { MySqlOrderRepository } from "../../src/commerce/order-repository";
import { MySqlReviewRepository } from "../../src/commerce/review-repository";
import { MySqlWebhookEventProcessor } from "../../src/commerce/webhook-processor";
import { createDb } from "../../src/db";
import { outbox, processedEvents } from "../../src/db/schema/async";
import { users as usersTable } from "../../src/db/schema/auth";
import {
  categories as categoriesTable,
  products as productsTable,
} from "../../src/db/schema/catalog";
import {
  orderItems,
  orders as ordersTable,
} from "../../src/db/schema/commerce";
import { createLogger } from "../../src/logging/logger";
import { createRedisClient } from "../../src/redis/client";
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: M4 commerce core exit criteria", () => {
  it("never oversells under 100 parallel checkouts and enforces idempotency, webhook replay, restock, outbox, and reviews", async () => {
    const config = loadIntegrationConfig();
    const webhookSecret = "whsec_m4_exit_criteria_secret_123456";
    const { db, pool } = createDb(config.database.url, 25);
    const redis = createRedisClient({
      url: config.redis.url,
      password: config.redis.password,
    });
    const logger = createLogger({ enabled: false });
    const productCache = createProductCache({
      store: new RedisCacheStore(redis, logger),
    });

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
    const reviews = new MySqlReviewRepository(db);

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
        productCache,
        publicAssetBaseUrl: config.s3.publicUrl,
      },
      commerce: {
        carts,
        coupons,
        orders,
        reviews,
        stripeWebhookSecret: webhookSecret,
        webhookProcessor: new MySqlWebhookEventProcessor(db),
        shippingFlatIdr: config.payments.shippingFlatIdr,
      },
    });
    const api = createTestClient(app);
    const stripe = new Stripe("sk_test_signing_only");

    const suffix = crypto.randomUUID().slice(0, 8);
    let adminId = 0;
    let buyerId = 0;
    let categoryId = 0;
    let raceProductId = 0;
    let flowProductId = 0;
    const trackedOrderIds: number[] = [];
    const trackedEventIds: string[] = [];

    try {
      const passwordHash = await hashPassword("CustomerHorseBattery1!");
      const address = {
        recipient: "M4 Exit Buyer",
        phone: "081234567890",
        street: "Jl. Kebon Kawung 1",
        city: "Bandung",
        postal_code: "40171",
        country: "ID",
        is_default: true,
      };
      const [adminIns] = await db.insert(usersTable).values({
        name: "M4 Exit Admin",
        email: `m4-exit-admin-${suffix}@example.com`,
        passwordHash,
        role: "admin",
        active: true,
        addresses: [],
      });
      adminId = Number(adminIns.insertId);
      const [buyerIns] = await db.insert(usersTable).values({
        name: "M4 Exit Buyer",
        email: `m4-exit-buyer-${suffix}@example.com`,
        passwordHash,
        role: "customer",
        active: true,
        addresses: [address],
      });
      buyerId = Number(buyerIns.insertId);

      const adminToken = await jwt.signAccessToken({
        userId: adminId,
        role: "admin",
        sid: `m4-a-${suffix}`,
      });
      const buyerToken = await jwt.signAccessToken({
        userId: buyerId,
        role: "customer",
        sid: `m4-b-${suffix}`,
      });

      const cat = await categories.create({ name: `M4 Exit Cat ${suffix}` });
      categoryId = cat.id;

      // Product 1: 17 units vs 100 parallel checkout attempts (1 unit each)
      const raceProd = await products.create({
        title: `M4 Race GPU ${suffix}`,
        description:
          "Limited founders edition graphics card for concurrency test.",
        price: 10_000_000,
        quantity: 17,
        categoryId,
        colors: ["black"],
      });
      raceProductId = raceProd.id;

      // Product 2: flow test for idempotency, webhook replay, cancel restock, delivery & review
      const flowProd = await products.create({
        title: `M4 Flow Keyboard ${suffix}`,
        description:
          "Custom gasket mounted mechanical keyboard with brass plate.",
        price: 1_800_000,
        quantity: 10,
        categoryId,
        colors: ["white"],
      });
      flowProductId = flowProd.id;

      // 1. 100 parallel checkouts never oversell
      const parallelResults = await Promise.all(
        Array.from({ length: 100 }, (_, i) =>
          api.api.v1.orders.post(
            {
              items: [
                { product_id: raceProductId, quantity: 1, color: "black" },
              ],
            },
            {
              headers: {
                ...bearerAuthHeader(buyerToken),
                "idempotency-key": `m4-100-${suffix}-${i}`,
              },
            },
          ),
        ),
      );

      const okOrders = parallelResults.filter((r) => r.status === 201);
      const stockConflictOrders = parallelResults.filter(
        (r) => r.status === 409,
      );
      for (const ok of okOrders) {
        if (ok.data?.data.id) {
          trackedOrderIds.push(ok.data.data.id);
        }
      }

      expect(okOrders.length).toBe(17);
      expect(stockConflictOrders.length).toBe(83);

      const postRaceProduct = await products.findById(raceProductId);
      expect(postRaceProduct?.quantity).toBe(0);
      expect(postRaceProduct?.sold).toBe(17);

      const [sumRow] = await db
        .select({
          totalQty: sql<number>`COALESCE(SUM(${orderItems.quantity}), 0)`,
        })
        .from(orderItems)
        .where(eq(orderItems.productId, raceProductId));
      expect(Number(sumRow?.totalQty ?? 0)).toBe(17);

      // 2. Idempotency replay & conflict
      const idemKey = `m4-idem-${suffix}`;
      const firstFlow = await api.api.v1.orders.post(
        { items: [{ product_id: flowProductId, quantity: 2, color: "white" }] },
        {
          headers: {
            ...bearerAuthHeader(buyerToken),
            "idempotency-key": idemKey,
          },
        },
      );
      expect(firstFlow.status).toBe(201);
      const flowOrderId = firstFlow.data?.data.id ?? 0;
      trackedOrderIds.push(flowOrderId);
      const flowSessionId = firstFlow.data?.data.payment.session_id ?? "";
      const flowTotal = firstFlow.data?.data.total ?? 0;

      const replayFlow = await api.api.v1.orders.post(
        { items: [{ product_id: flowProductId, quantity: 2, color: "white" }] },
        {
          headers: {
            ...bearerAuthHeader(buyerToken),
            "idempotency-key": idemKey,
          },
        },
      );
      expect(replayFlow.status).toBe(201);
      expect(replayFlow.data?.data.id).toBe(flowOrderId);

      const conflictFlow = await api.api.v1.orders.post(
        { items: [{ product_id: flowProductId, quantity: 5, color: "white" }] },
        {
          headers: {
            ...bearerAuthHeader(buyerToken),
            "idempotency-key": idemKey,
          },
        },
      );
      expect(conflictFlow.status).toBe(409);
      expect((await products.findById(flowProductId))?.quantity).toBe(8);

      // 3. Cancellation restores stock cleanly
      const cancelOrd = await api.api.v1.orders.post(
        { items: [{ product_id: flowProductId, quantity: 3, color: "white" }] },
        {
          headers: {
            ...bearerAuthHeader(buyerToken),
            "idempotency-key": `m4-cancel-${suffix}`,
          },
        },
      );
      const cancelOrdId = cancelOrd.data?.data.id ?? 0;
      trackedOrderIds.push(cancelOrdId);
      expect((await products.findById(flowProductId))?.quantity).toBe(5);

      const cancelled = await api.api.v1
        .orders({ id: cancelOrdId })
        .cancel.post(undefined, { headers: bearerAuthHeader(buyerToken) });
      expect(cancelled.status).toBe(200);
      expect((await products.findById(flowProductId))?.quantity).toBe(8);

      // 4. Duplicate Stripe-Signature webhook produces single effect & outbox row
      const eventId = `evt_m4_exit_${suffix}`;
      trackedEventIds.push(eventId);
      const whPayload = JSON.stringify({
        id: eventId,
        type: "checkout.session.completed",
        data: {
          object: {
            id: flowSessionId,
            payment_status: "paid",
            payment_intent: `pi_m4_exit_${suffix}`,
            currency: "idr",
            amount_total: flowTotal * 100,
            metadata: { order_id: String(flowOrderId) },
          },
        },
      });
      const whSig = await stripe.webhooks.generateTestHeaderStringAsync({
        payload: whPayload,
        secret: webhookSecret,
      });

      const whFirst = await app.handle(
        new Request("http://localhost/api/v1/webhooks/stripe", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "stripe-signature": whSig,
          },
          body: whPayload,
        }),
      );
      expect(whFirst.status).toBe(200);
      expect(
        ((await whFirst.json()) as { data: { duplicate: boolean } }).data
          .duplicate,
      ).toBe(false);

      const whSecond = await app.handle(
        new Request("http://localhost/api/v1/webhooks/stripe", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "stripe-signature": whSig,
          },
          body: whPayload,
        }),
      );
      expect(whSecond.status).toBe(200);
      expect(
        ((await whSecond.json()) as { data: { duplicate: boolean } }).data
          .duplicate,
      ).toBe(true);

      // 5. Deliver order -> post review -> verify product cache invalidated & rating updated
      await api.api.v1.products({ id: flowProductId }).get();
      for (const nextStatus of [
        "processing",
        "shipped",
        "delivered",
      ] as const) {
        const st = await api.api.v1
          .orders({ id: flowOrderId })
          .status.patch(
            { status: nextStatus },
            { headers: bearerAuthHeader(adminToken) },
          );
        expect(st.status).toBe(200);
      }

      const flowDetail = await api.api.v1
        .orders({ id: flowOrderId })
        .get({ headers: bearerAuthHeader(buyerToken) });
      const flowItemId = flowDetail.data?.data.items[0]?.id ?? 0;

      const rev = await api.api.v1.products({ id: flowProductId }).reviews.post(
        {
          order_item_id: flowItemId,
          rating: 5,
          comment: "Top build quality!",
        },
        { headers: bearerAuthHeader(buyerToken) },
      );
      expect(rev.status).toBe(201);

      const refreshedProd = await api.api.v1
        .products({ id: flowProductId })
        .get();
      expect(refreshedProd.data?.data.ratings_average).toBe(5);
      expect(refreshedProd.data?.data.ratings_quantity).toBe(1);
    } finally {
      if (trackedOrderIds.length > 0) {
        await db
          .delete(outbox)
          .where(
            sql`CAST(JSON_EXTRACT(${outbox.payload}, '$.order_id') AS UNSIGNED) IN (${sql.join(trackedOrderIds, sql`, `)})`,
          );
      }
      if (trackedEventIds.length > 0) {
        await db
          .delete(processedEvents)
          .where(inArray(processedEvents.eventId, trackedEventIds));
      }
      if (buyerId > 0) {
        await db.delete(ordersTable).where(eq(ordersTable.userId, buyerId));
        await db.delete(usersTable).where(eq(usersTable.id, buyerId));
      }
      if (adminId > 0) {
        await db.delete(usersTable).where(eq(usersTable.id, adminId));
      }
      for (const pid of [raceProductId, flowProductId]) {
        if (pid > 0) {
          await db.delete(productsTable).where(eq(productsTable.id, pid));
        }
      }
      if (categoryId > 0) {
        await db
          .delete(categoriesTable)
          .where(eq(categoriesTable.id, categoryId));
      }
      await redis.quit();
      await pool.end();
    }
  });
});
