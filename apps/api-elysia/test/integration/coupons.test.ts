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
import { createDb } from "../../src/db";
import { users as usersTable } from "../../src/db/schema/auth";
import {
  categories as categoriesTable,
  products as productsTable,
} from "../../src/db/schema/catalog";
import {
  carts as cartsTable,
  coupons as couponsTable,
} from "../../src/db/schema/commerce";
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Coupon CRUD & validation against MySQL", () => {
  it("persists coupons, enforces duplicate code conflict, validates against live MySQL cart, and deactivates cleanly", async () => {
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
      },
    });
    const api = createTestClient(app);

    const suffix = crypto.randomUUID().slice(0, 8).toUpperCase();
    let adminId = 0;
    let customerId = 0;
    let categoryId = 0;
    let productId = 0;
    let couponId = 0;

    try {
      const passwordHash = await hashPassword("HorseBatteryStaple1!");
      const [adminInsert] = await db.insert(usersTable).values({
        name: "Coupon Admin",
        email: `cpn-admin-${suffix}@example.com`,
        passwordHash,
        role: "admin",
        active: true,
        addresses: [],
      });
      adminId = Number(adminInsert.insertId);
      const [custInsert] = await db.insert(usersTable).values({
        name: "Coupon Customer",
        email: `cpn-cust-${suffix}@example.com`,
        passwordHash,
        role: "customer",
        active: true,
        addresses: [],
      });
      customerId = Number(custInsert.insertId);

      const adminToken = await jwt.signAccessToken({
        userId: adminId,
        role: "admin",
        sid: `cpn-admin-${suffix}`,
      });
      const customerToken = await jwt.signAccessToken({
        userId: customerId,
        role: "customer",
        sid: `cpn-cust-${suffix}`,
      });

      const cat = await categories.create({ name: `Coupon Cat ${suffix}` });
      categoryId = cat.id;
      const prod = await products.create({
        title: `Coupon Laptop ${suffix}`,
        description:
          "Ultrabook computer with matte aluminum body and SSD storage.",
        price: 800_000,
        quantity: 5,
        categoryId,
        colors: [],
      });
      productId = prod.id;

      await api.api.v1.cart.items.post(
        { product_id: productId, quantity: 1 },
        { headers: bearerAuthHeader(customerToken) },
      );

      const now = Date.now();
      const created = await api.api.v1.coupons.post(
        {
          code: `SAVE${suffix}`,
          type: "percent",
          value: 15,
          min_purchase: 500_000,
          max_discount: 75_000,
          quota: 10,
          per_user_limit: 1,
          starts_at: new Date(now - 60_000).toISOString(),
          expires_at: new Date(now + 86_400_000).toISOString(),
        },
        { headers: bearerAuthHeader(adminToken) },
      );
      expect(created.status).toBe(201);
      couponId = created.data?.data.id ?? 0;

      const validated = await api.api.v1.coupons.validate.post(
        { code: `save${suffix.toLowerCase()}` },
        { headers: bearerAuthHeader(customerToken) },
      );
      expect(validated.status).toBe(200);
      expect(validated.data?.data).toEqual({
        code: `SAVE${suffix}`,
        discount: 75_000,
        final_total: 725_000,
        valid: true,
      });

      const dup = await api.api.v1.coupons.post(
        {
          code: `SAVE${suffix}`,
          type: "fixed",
          value: 10_000,
          starts_at: new Date(now - 60_000).toISOString(),
          expires_at: new Date(now + 86_400_000).toISOString(),
        },
        { headers: bearerAuthHeader(adminToken) },
      );
      expect(dup.status).toBe(409);

      const deactivated = await api.api.v1
        .coupons({ id: couponId })
        .delete(undefined, { headers: bearerAuthHeader(adminToken) });
      expect(deactivated.status).toBe(204);

      const afterDelete = await api.api.v1.coupons.validate.post(
        { code: `SAVE${suffix}` },
        { headers: bearerAuthHeader(customerToken) },
      );
      expect(afterDelete.status).toBe(409);
    } finally {
      if (couponId > 0) {
        await db.delete(couponsTable).where(eq(couponsTable.id, couponId));
      }
      if (customerId > 0) {
        await db.delete(cartsTable).where(eq(cartsTable.userId, customerId));
        await db.delete(usersTable).where(eq(usersTable.id, customerId));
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
