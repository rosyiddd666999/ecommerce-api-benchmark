import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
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
import { MySqlReviewRepository } from "../../src/commerce/review-repository";
import { createDb } from "../../src/db";
import { users as usersTable } from "../../src/db/schema/auth";
import {
  categories as categoriesTable,
  products as productsTable,
} from "../../src/db/schema/catalog";
import { orders as ordersTable } from "../../src/db/schema/commerce";
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Verified purchase reviews & rating aggregates in MySQL", () => {
  it("enforces delivered status, uq_reviews_order_item_id, and recalculates products.ratings_average/ratings_quantity synchronously", async () => {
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
        publicAssetBaseUrl: config.s3.publicUrl,
      },
      commerce: {
        carts,
        coupons,
        orders,
        reviews,
        shippingFlatIdr: config.payments.shippingFlatIdr,
      },
    });
    const api = createTestClient(app);

    const suffix = crypto.randomUUID().slice(0, 8);
    let userAId = 0;
    let userBId = 0;
    let categoryId = 0;
    let productId = 0;

    try {
      const passwordHash = await hashPassword("CustomerHorseBattery1!");
      const address = {
        recipient: "Reviewer",
        phone: "081234567890",
        street: "Jl. Ciumbuleuit 5",
        city: "Bandung",
        postal_code: "40141",
        country: "ID",
        is_default: true,
      };
      const [uA] = await db.insert(usersTable).values({
        name: "Reviewer A",
        email: `rev-a-${suffix}@example.com`,
        passwordHash,
        role: "customer",
        active: true,
        addresses: [address],
      });
      userAId = Number(uA.insertId);
      const [uB] = await db.insert(usersTable).values({
        name: "Reviewer B",
        email: `rev-b-${suffix}@example.com`,
        passwordHash,
        role: "customer",
        active: true,
        addresses: [address],
      });
      userBId = Number(uB.insertId);

      const tokenA = await jwt.signAccessToken({
        userId: userAId,
        role: "customer",
        sid: `rev-a-${suffix}`,
      });
      const tokenB = await jwt.signAccessToken({
        userId: userBId,
        role: "customer",
        sid: `rev-b-${suffix}`,
      });

      const cat = await categories.create({ name: `Rev Cat ${suffix}` });
      categoryId = cat.id;
      const prod = await products.create({
        title: `Rev Monitor ${suffix}`,
        description:
          "Color-calibrated 32-inch reference monitor with Thunderbolt hub.",
        price: 6_000_000,
        quantity: 10,
        categoryId,
        colors: [],
      });
      productId = prod.id;

      const ordA = await api.api.v1.orders.post(
        { items: [{ product_id: productId, quantity: 1 }] },
        {
          headers: {
            ...bearerAuthHeader(tokenA),
            "idempotency-key": `rev-a-${suffix}`,
          },
        },
      );
      const ordB = await api.api.v1.orders.post(
        { items: [{ product_id: productId, quantity: 1 }] },
        {
          headers: {
            ...bearerAuthHeader(tokenB),
            "idempotency-key": `rev-b-${suffix}`,
          },
        },
      );
      const ordAId = ordA.data?.data.id ?? 0;
      const ordBId = ordB.data?.data.id ?? 0;

      // Mark orders delivered directly in MySQL
      for (const oid of [ordAId, ordBId]) {
        await db
          .update(ordersTable)
          .set({
            status: "delivered",
            paymentStatus: "paid",
            paidAt: new Date(),
            deliveredAt: new Date(),
          })
          .where(eq(ordersTable.id, oid));
      }

      const detA = await api.api.v1
        .orders({ id: ordAId })
        .get({ headers: bearerAuthHeader(tokenA) });
      const detB = await api.api.v1
        .orders({ id: ordBId })
        .get({ headers: bearerAuthHeader(tokenB) });
      const itemAId = detA.data?.data.items[0]?.id ?? 0;
      const itemBId = detB.data?.data.items[0]?.id ?? 0;

      const revA = await api.api.v1
        .products({ id: productId })
        .reviews.post(
          { order_item_id: itemAId, rating: 5, comment: "Mantap" },
          { headers: bearerAuthHeader(tokenA) },
        );
      expect(revA.status).toBe(201);

      const revB = await api.api.v1
        .products({ id: productId })
        .reviews.post(
          { order_item_id: itemBId, rating: 4, comment: "Cukup baik" },
          { headers: bearerAuthHeader(tokenB) },
        );
      expect(revB.status).toBe(201);

      // Duplicate order_item_id returns 409 CONFLICT
      const dup = await api.api.v1
        .products({ id: productId })
        .reviews.post(
          { order_item_id: itemAId, rating: 1 },
          { headers: bearerAuthHeader(tokenA) },
        );
      expect(dup.status).toBe(409);

      // Average of (5, 4) = 4.5, quantity = 2
      const prodMid = await products.findById(productId);
      expect(prodMid?.ratingsAverage).toBe(4.5);
      expect(prodMid?.ratingsQuantity).toBe(2);

      // Delete first review -> average 4, quantity 1
      const delA = await api.api.v1
        .reviews({ id: revA.data?.data.id ?? 0 })
        .delete(undefined, { headers: bearerAuthHeader(tokenA) });
      expect(delA.status).toBe(204);

      const prodAfter = await products.findById(productId);
      expect(prodAfter?.ratingsAverage).toBe(4);
      expect(prodAfter?.ratingsQuantity).toBe(1);
    } finally {
      if (userAId > 0) {
        await db.delete(ordersTable).where(eq(ordersTable.userId, userAId));
        await db.delete(usersTable).where(eq(usersTable.id, userAId));
      }
      if (userBId > 0) {
        await db.delete(ordersTable).where(eq(ordersTable.userId, userBId));
        await db.delete(usersTable).where(eq(usersTable.id, userBId));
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
