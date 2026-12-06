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
import { users as usersTable } from "../../src/db/schema/auth";
import {
  categories as categoriesTable,
  products as productsTable,
} from "../../src/db/schema/catalog";
import {
  carts as cartsTable,
  couponRedemptions,
  coupons as couponsTable,
  orders as ordersTable,
} from "../../src/db/schema/commerce";
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Checkout SELECT FOR UPDATE & MySQL persistence", () => {
  it("prevents overselling under parallel MySQL checkouts and preserves exact stock + coupon redemptions", async () => {
    const config = loadIntegrationConfig();
    const { db, pool } = createDb(config.database.url, 10);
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
    let couponId = 0;
    const createdOrderIds: number[] = [];

    try {
      const [userInsert] = await db.insert(usersTable).values({
        name: "Order Buyer",
        email: `order-buyer-${suffix}@example.com`,
        passwordHash: await hashPassword("CustomerHorseBattery1!"),
        role: "customer",
        active: true,
        addresses: [
          {
            recipient: "Order Buyer",
            phone: "081234567890",
            street: "Jl. Merdeka 10",
            city: "Bandung",
            postal_code: "40111",
            country: "ID",
            is_default: true,
          },
        ],
      });
      userId = Number(userInsert.insertId);
      const token = await jwt.signAccessToken({
        userId,
        role: "customer",
        sid: `ord-sid-${suffix}`,
      });

      const cat = await categories.create({ name: `Ord Cat ${suffix}` });
      categoryId = cat.id;
      const prod = await products.create({
        title: `Limited Keyboard ${suffix}`,
        description:
          "Limited batch CNC keyboard with hot-swap sockets and brass weight.",
        price: 1_000_000,
        quantity: 3,
        categoryId,
        colors: ["black"],
      });
      productId = prod.id;

      const createdCoupon = await coupons.create({
        code: `RACE${suffix.toUpperCase()}`,
        type: "fixed",
        value: 100_000,
        quota: 2,
        perUserLimit: 5,
        startsAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() + 86_400_000),
      });
      couponId = createdCoupon.id;

      // Run 8 concurrent checkouts for quantity=1 against stock=3
      const responses = await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          api.api.v1.orders.post(
            {
              items: [{ product_id: productId, quantity: 1, color: "black" }],
              coupon_code: createdCoupon.code,
            },
            {
              headers: {
                ...bearerAuthHeader(token),
                "idempotency-key": `race-${suffix}-${index}`,
              },
            },
          ),
        ),
      );

      const succeeded = responses.filter((r) => r.status === 201);
      const failedStockOrCoupon = responses.filter((r) => r.status === 409);

      for (const ok of succeeded) {
        if (ok.data?.data.id) {
          createdOrderIds.push(ok.data.data.id);
        }
      }

      // Coupon quota=2 + stock=3 means at most 2 orders using that coupon can succeed; 0 oversell!
      expect(succeeded.length).toBe(2);
      expect(failedStockOrCoupon.length).toBe(6);

      const finalProd = await products.findById(productId);
      expect(finalProd?.quantity).toBe(1);
      expect(finalProd?.sold).toBe(2);

      const redemptions = await db
        .select()
        .from(couponRedemptions)
        .where(eq(couponRedemptions.couponId, couponId));
      expect(redemptions.length).toBe(2);
    } finally {
      if (createdOrderIds.length > 0) {
        await db
          .delete(ordersTable)
          .where(inArray(ordersTable.id, createdOrderIds));
      }
      if (couponId > 0) {
        await db.delete(couponsTable).where(eq(couponsTable.id, couponId));
      }
      if (userId > 0) {
        await db.delete(cartsTable).where(eq(cartsTable.userId, userId));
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
