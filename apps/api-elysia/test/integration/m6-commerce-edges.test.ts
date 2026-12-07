import { describe, expect, it } from "bun:test";
import { eq, inArray } from "drizzle-orm";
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
import { createDb } from "../../src/db";
import { outbox } from "../../src/db/schema/async";
import { users as usersTable } from "../../src/db/schema/auth";
import {
  categories as categoriesTable,
  products as productsTable,
} from "../../src/db/schema/catalog";
import {
  couponRedemptions,
  coupons as couponsTable,
  orders as ordersTable,
} from "../../src/db/schema/commerce";
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Coupon limits, order viewer isolation, and listing pagination", () => {
  it("enforces global quota and per_user_limit atomically and isolates order reads/pagination per viewer", async () => {
    const config = loadIntegrationConfig();
    const { db, pool } = createDb(config.database.url, 8);
    const jwt = createJwtService({
      accessSecret: config.auth.jwtAccessSecret,
      accessTtl: config.auth.jwtAccessTtl,
    });
    const tokenService = createAuthTokenService({
      jwt,
      store: new MySqlRefreshTokenStore(db),
      refreshTtl: config.auth.jwtRefreshTtl,
    });

    const app = createApp({
      auth: {
        users: new MySqlUserRepository(db),
        jwt,
        tokenService,
        cookie: {
          secure: false,
          maxAgeSeconds: tokenService.refreshTtlSeconds,
        },
      },
      catalog: {
        categories: new MySqlCategoryRepository(db),
        products: new MySqlProductRepository(db),
        publicAssetBaseUrl: config.s3.publicUrl,
      },
      commerce: {
        carts: new MySqlCartRepository(db),
        coupons: new MySqlCouponRepository(db),
        orders: new MySqlOrderRepository(db),
      },
    });
    const api = createTestClient(app);

    const suffix = crypto.randomUUID().slice(0, 8);
    let userAId = 0;
    let userBId = 0;
    let adminId = 0;
    let categoryId = 0;
    let productId = 0;
    let couponId = 0;
    const createdOrderIds: number[] = [];

    try {
      const passwordHash = await hashPassword("HorseBatteryStaple1!");
      const [uA] = await db.insert(usersTable).values({
        name: "Order Owner A",
        email: `m6-owner-a-${suffix}@example.com`,
        passwordHash,
        role: "customer",
        active: true,
        addresses: [],
      });
      userAId = Number(uA.insertId);

      const [uB] = await db.insert(usersTable).values({
        name: "Order Viewer B",
        email: `m6-owner-b-${suffix}@example.com`,
        passwordHash,
        role: "customer",
        active: true,
        addresses: [],
      });
      userBId = Number(uB.insertId);

      const [adm] = await db.insert(usersTable).values({
        name: "Order Admin",
        email: `m6-admin-${suffix}@example.com`,
        passwordHash,
        role: "admin",
        active: true,
        addresses: [],
      });
      adminId = Number(adm.insertId);

      const [tokenA, tokenB, tokenAdmin] = await Promise.all([
        jwt.signAccessToken({
          userId: userAId,
          role: "customer",
          sid: `a-${suffix}`,
        }),
        jwt.signAccessToken({
          userId: userBId,
          role: "customer",
          sid: `b-${suffix}`,
        }),
        jwt.signAccessToken({
          userId: adminId,
          role: "admin",
          sid: `adm-${suffix}`,
        }),
      ]);

      const [cat] = await db.insert(categoriesTable).values({
        name: `M6 Edge Category ${suffix}`,
        slug: `m6-edge-cat-${suffix}`,
      });
      categoryId = Number(cat.insertId);

      const [prod] = await db.insert(productsTable).values({
        categoryId,
        title: `M6 Edge Product ${suffix}`,
        slug: `m6-edge-prod-${suffix}`,
        description: "Integration edge product",
        price: 100_000,
        quantity: 20,
        sold: 0,
        colors: ["black"],
        active: true,
      });
      productId = Number(prod.insertId);

      const [cpn] = await db.insert(couponsTable).values({
        code: `M6QUOTA-${suffix.toUpperCase()}`,
        type: "fixed",
        value: 10_000,
        minPurchase: 50_000,
        quota: 2,
        perUserLimit: 1,
        startsAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() + 86_400_000),
        active: true,
        createdBy: adminId,
      });
      couponId = Number(cpn.insertId);

      const address = {
        recipient: "Edge Customer",
        phone: "08123456789",
        street: "Jl. Edge 10",
        city: "Surabaya",
        postal_code: "60111",
        country: "ID",
      };

      // User A races 2 parallel checkouts using the same perUserLimit=1 coupon -> at most 1 succeeds
      const parallelUserACalls = await Promise.all([
        api.api.v1.orders.post(
          {
            items: [{ product_id: productId, quantity: 1, color: "black" }],
            shipping_address: address,
            coupon_code: `M6QUOTA-${suffix.toUpperCase()}`,
          },
          {
            headers: {
              ...bearerAuthHeader(tokenA),
              "Idempotency-Key": `m6-race-1-${suffix}`,
            },
          },
        ),
        api.api.v1.orders.post(
          {
            items: [{ product_id: productId, quantity: 1, color: "black" }],
            shipping_address: address,
            coupon_code: `M6QUOTA-${suffix.toUpperCase()}`,
          },
          {
            headers: {
              ...bearerAuthHeader(tokenA),
              "Idempotency-Key": `m6-race-2-${suffix}`,
            },
          },
        ),
      ]);

      const succeededA = parallelUserACalls.filter((r) => r.status === 201);
      const rejectedA = parallelUserACalls.filter((r) => r.status === 409);
      expect(succeededA).toHaveLength(1);
      expect(rejectedA).toHaveLength(1);

      const firstOrderPayload = succeededA[0]?.data?.data;
      const orderAId =
        firstOrderPayload && "id" in firstOrderPayload
          ? firstOrderPayload.id
          : 0;
      expect(orderAId).toBeGreaterThan(0);
      createdOrderIds.push(orderAId);

      // User B redeems the 2nd global quota slot -> succeeds (2/2 used)
      const userBCouponOrder = await api.api.v1.orders.post(
        {
          items: [{ product_id: productId, quantity: 1, color: "black" }],
          shipping_address: address,
          coupon_code: `M6QUOTA-${suffix.toUpperCase()}`,
        },
        {
          headers: {
            ...bearerAuthHeader(tokenB),
            "Idempotency-Key": `m6-quota-b-${suffix}`,
          },
        },
      );
      expect(userBCouponOrder.status).toBe(201);
      if (userBCouponOrder.data?.data && "id" in userBCouponOrder.data.data) {
        createdOrderIds.push(userBCouponOrder.data.data.id);
      }

      // Third user (Admin) cannot exceed global quota 2/2 -> 409 COUPON_INVALID
      const exhaustedQuotaRes = await api.api.v1.orders.post(
        {
          items: [{ product_id: productId, quantity: 1, color: "black" }],
          shipping_address: address,
          coupon_code: `M6QUOTA-${suffix.toUpperCase()}`,
        },
        {
          headers: {
            ...bearerAuthHeader(tokenAdmin),
            "Idempotency-Key": `m6-quota-adm-${suffix}`,
          },
        },
      );
      expect(exhaustedQuotaRes.status).toBe(409);

      // User A places a second regular order (no coupon) so listing pagination shows 2 orders
      const secondOrderRes = await api.api.v1.orders.post(
        {
          items: [{ product_id: productId, quantity: 1, color: "black" }],
          shipping_address: address,
        },
        {
          headers: {
            ...bearerAuthHeader(tokenA),
            "Idempotency-Key": `m6-plain-${suffix}`,
          },
        },
      );
      expect(secondOrderRes.status).toBe(201);
      const secondOrderPayload = secondOrderRes.data?.data;
      if (secondOrderPayload && "id" in secondOrderPayload) {
        createdOrderIds.push(secondOrderPayload.id);
      }

      // User B cannot view or cancel User A's order -> 404
      const forbiddenRead = await api.api.v1
        .orders({ id: orderAId })
        .get({ headers: bearerAuthHeader(tokenB) });
      expect(forbiddenRead.status).toBe(404);

      const forbiddenCancel = await api.api.v1
        .orders({ id: orderAId })
        .cancel.post({}, { headers: bearerAuthHeader(tokenB) });
      expect(forbiddenCancel.status).toBe(404);

      // Admin CAN view User A's order
      const adminRead = await api.api.v1
        .orders({ id: orderAId })
        .get({ headers: bearerAuthHeader(tokenAdmin) });
      expect(adminRead.status).toBe(200);
      expect(adminRead.data?.data.id).toBe(orderAId);

      // User A list pagination works cleanly on MySQL
      const page1 = await api.api.v1.orders.get({
        query: { page: 1, limit: 1 },
        headers: bearerAuthHeader(tokenA),
      });
      expect(page1.status).toBe(200);
      expect(page1.data?.data).toHaveLength(1);
      expect(page1.data?.meta.total).toBe(2);
      expect(page1.data?.meta.total_pages).toBe(2);

      // User B list sees only their 1 order (never User A's orders)
      const userBList = await api.api.v1.orders.get({
        headers: bearerAuthHeader(tokenB),
      });
      expect(userBList.status).toBe(200);
      expect(userBList.data?.data).toHaveLength(1);
      expect(userBList.data?.data[0]?.user_id).toBe(userBId);
    } finally {
      const cleanupUsers = [userAId, userBId, adminId].filter((id) => id > 0);
      if (couponId > 0) {
        await db
          .delete(couponRedemptions)
          .where(eq(couponRedemptions.couponId, couponId));
      }
      if (cleanupUsers.length > 0) {
        const userOrders = await db
          .select({ id: ordersTable.id })
          .from(ordersTable)
          .where(inArray(ordersTable.userId, cleanupUsers));
        const userOrderIds = userOrders.map((o) => o.id);
        if (userOrderIds.length > 0) {
          const allOutbox = await db.select().from(outbox);
          const toDelete = allOutbox
            .filter(
              (row) =>
                typeof row.payload?.order_id === "number" &&
                userOrderIds.includes(row.payload.order_id),
            )
            .map((row) => row.id);
          if (toDelete.length > 0) {
            await db.delete(outbox).where(inArray(outbox.id, toDelete));
          }
          await db
            .delete(couponRedemptions)
            .where(inArray(couponRedemptions.orderId, userOrderIds));
          await db
            .delete(ordersTable)
            .where(inArray(ordersTable.id, userOrderIds));
        }
      }
      if (couponId > 0) {
        await db.delete(couponsTable).where(eq(couponsTable.id, couponId));
      }
      if (productId > 0) {
        await db.delete(productsTable).where(eq(productsTable.id, productId));
      }
      if (categoryId > 0) {
        await db
          .delete(categoriesTable)
          .where(eq(categoriesTable.id, categoryId));
      }
      if (cleanupUsers.length > 0) {
        await db.delete(usersTable).where(inArray(usersTable.id, cleanupUsers));
      }
      await pool.end();
    }
  });
});
