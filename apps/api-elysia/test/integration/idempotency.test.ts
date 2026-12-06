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

describe("Integration: Checkout Idempotency-Key against MySQL", () => {
  it("handles concurrent duplicate Idempotency-Key requests and payload conflicts cleanly in MySQL", async () => {
    const config = loadIntegrationConfig();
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
        shippingFlatIdr: config.payments.shippingFlatIdr,
      },
    });
    const api = createTestClient(app);

    const suffix = crypto.randomUUID().slice(0, 8);
    let userId = 0;
    let categoryId = 0;
    let productId = 0;

    try {
      const [userInsert] = await db.insert(usersTable).values({
        name: "Idem Buyer",
        email: `idem-buyer-${suffix}@example.com`,
        passwordHash: await hashPassword("CustomerHorseBattery1!"),
        role: "customer",
        active: true,
        addresses: [
          {
            recipient: "Idem Buyer",
            phone: "081234567890",
            street: "Jl. Setiabudi 1",
            city: "Bandung",
            postal_code: "40141",
            country: "ID",
            is_default: true,
          },
        ],
      });
      userId = Number(userInsert.insertId);
      const token = await jwt.signAccessToken({
        userId,
        role: "customer",
        sid: `idem-sid-${suffix}`,
      });

      const cat = await categories.create({ name: `Idem Cat ${suffix}` });
      categoryId = cat.id;
      const prod = await products.create({
        title: `Idem Tablet ${suffix}`,
        description:
          "High resolution digital drawing tablet with pressure stylus.",
        price: 2_000_000,
        quantity: 5,
        categoryId,
        colors: [],
      });
      productId = prod.id;

      const key = `idem-race-${suffix}`;
      const parallelResponses = await Promise.all(
        Array.from({ length: 4 }, () =>
          api.api.v1.orders.post(
            { items: [{ product_id: productId, quantity: 2 }] },
            {
              headers: {
                ...bearerAuthHeader(token),
                "idempotency-key": key,
              },
            },
          ),
        ),
      );

      for (const res of parallelResponses) {
        expect(res.status).toBe(201);
      }

      const uniqueIds = new Set(parallelResponses.map((r) => r.data?.data.id));
      expect(uniqueIds.size).toBe(1);

      // Stock decremented only once (5 -> 3)
      const prodAfter = await products.findById(productId);
      expect(prodAfter?.quantity).toBe(3);

      // Different payload with same key triggers 409 IDEMPOTENCY_CONFLICT
      const conflict = await api.api.v1.orders.post(
        { items: [{ product_id: productId, quantity: 1 }] },
        {
          headers: {
            ...bearerAuthHeader(token),
            "idempotency-key": key,
          },
        },
      );
      expect(conflict.status).toBe(409);
    } finally {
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
