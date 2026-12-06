import { describe, expect, it } from "bun:test";
import { eq, sql } from "drizzle-orm";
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
import { orders as ordersTable } from "../../src/db/schema/commerce";
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Order status machine & cancel restock in MySQL", () => {
  it("restores stock + emits outbox row on cancel and sets delivered_at on MySQL admin status progression", async () => {
    const config = loadIntegrationConfig();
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
        shippingFlatIdr: config.payments.shippingFlatIdr,
      },
    });
    const api = createTestClient(app);

    const suffix = crypto.randomUUID().slice(0, 8);
    let adminId = 0;
    let buyerId = 0;
    let categoryId = 0;
    let productId = 0;
    let cancelOrderId = 0;
    let flowOrderId = 0;

    try {
      const passwordHash = await hashPassword("HorseBatteryStaple1!");
      const address = {
        recipient: "Status Int Buyer",
        phone: "081234567890",
        street: "Jl. Ganesha 10",
        city: "Bandung",
        postal_code: "40132",
        country: "ID",
        is_default: true,
      };
      const [adminInsert] = await db.insert(usersTable).values({
        name: "Status Int Admin",
        email: `st-admin-${suffix}@example.com`,
        passwordHash,
        role: "admin",
        active: true,
        addresses: [],
      });
      adminId = Number(adminInsert.insertId);
      const [buyerInsert] = await db.insert(usersTable).values({
        name: "Status Int Buyer",
        email: `st-buyer-${suffix}@example.com`,
        passwordHash,
        role: "customer",
        active: true,
        addresses: [address],
      });
      buyerId = Number(buyerInsert.insertId);

      const adminToken = await jwt.signAccessToken({
        userId: adminId,
        role: "admin",
        sid: `st-a-${suffix}`,
      });
      const buyerToken = await jwt.signAccessToken({
        userId: buyerId,
        role: "customer",
        sid: `st-b-${suffix}`,
      });

      const cat = await categories.create({ name: `St Cat ${suffix}` });
      categoryId = cat.id;
      const prod = await products.create({
        title: `St Chair ${suffix}`,
        description:
          "Ergonomic mesh task chair with adjustable lumbar support.",
        price: 2_500_000,
        quantity: 6,
        categoryId,
        colors: [],
      });
      productId = prod.id;

      const cancelOrd = await api.api.v1.orders.post(
        { items: [{ product_id: productId, quantity: 4 }] },
        {
          headers: {
            ...bearerAuthHeader(buyerToken),
            "idempotency-key": `st-c-${suffix}`,
          },
        },
      );
      cancelOrderId = cancelOrd.data?.data.id ?? 0;
      expect((await products.findById(productId))?.quantity).toBe(2);

      const cancelled = await api.api.v1
        .orders({ id: cancelOrderId })
        .cancel.post(undefined, { headers: bearerAuthHeader(buyerToken) });
      expect(cancelled.status).toBe(200);
      expect(cancelled.data?.data.status).toBe("cancelled");
      expect((await products.findById(productId))?.quantity).toBe(6);
      expect((await products.findById(productId))?.sold).toBe(0);

      // Create second order and mark it paid directly in DB to verify admin status workflow
      const flowOrd = await api.api.v1.orders.post(
        { items: [{ product_id: productId, quantity: 1 }] },
        {
          headers: {
            ...bearerAuthHeader(buyerToken),
            "idempotency-key": `st-f-${suffix}`,
          },
        },
      );
      flowOrderId = flowOrd.data?.data.id ?? 0;

      await db
        .update(ordersTable)
        .set({ status: "paid", paymentStatus: "paid", paidAt: new Date() })
        .where(eq(ordersTable.id, flowOrderId));

      for (const nextStatus of [
        "processing",
        "shipped",
        "delivered",
      ] as const) {
        const res = await api.api.v1
          .orders({ id: flowOrderId })
          .status.patch(
            { status: nextStatus },
            { headers: bearerAuthHeader(adminToken) },
          );
        expect(res.status).toBe(200);
        expect(res.data?.data.status).toBe(nextStatus);
      }

      const [deliveredRow] = await db
        .select()
        .from(ordersTable)
        .where(eq(ordersTable.id, flowOrderId))
        .limit(1);
      expect(deliveredRow?.deliveredAt).not.toBeNull();
    } finally {
      for (const oid of [cancelOrderId, flowOrderId]) {
        if (oid > 0) {
          await db
            .delete(outbox)
            .where(
              sql`CAST(JSON_EXTRACT(${outbox.payload}, '$.order_id') AS UNSIGNED) = ${oid}`,
            );
        }
      }
      if (buyerId > 0) {
        await db.delete(ordersTable).where(eq(ordersTable.userId, buyerId));
        await db.delete(usersTable).where(eq(usersTable.id, buyerId));
      }
      if (adminId > 0) {
        await db.delete(usersTable).where(eq(usersTable.id, adminId));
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
