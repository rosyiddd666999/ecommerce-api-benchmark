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
import type { PaymentGateway } from "../../src/commerce/payment-gateway";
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

describe("Integration: PaymentGateway failure compensation against MySQL", () => {
  it("cancels pending order and restores MySQL product stock + sold when Stripe session creation fails", async () => {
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

    const failingGateway: PaymentGateway = {
      provider: "stripe",
      createCheckoutSession: async () => {
        throw new Error("Simulated Stripe outage");
      },
      buildCheckoutMetadata: (orderId, sessionId) => ({
        provider: "stripe",
        session_id: sessionId ?? "",
        checkout_url: `https://checkout.stripe.com/pay/${orderId}`,
      }),
    };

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
        paymentGateway: failingGateway,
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
        name: "Pay Comp Buyer",
        email: `pay-comp-${suffix}@example.com`,
        passwordHash: await hashPassword("CustomerHorseBattery1!"),
        role: "customer",
        active: true,
        addresses: [
          {
            recipient: "Pay Comp Buyer",
            phone: "081234567890",
            street: "Jl. Braga 12",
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
        sid: `pay-sid-${suffix}`,
      });

      const cat = await categories.create({ name: `Pay Cat ${suffix}` });
      categoryId = cat.id;
      const prod = await products.create({
        title: `Monitor 4K ${suffix}`,
        description: "27-inch IPS 4K monitor with USB-C power delivery.",
        price: 4_000_000,
        quantity: 5,
        categoryId,
        colors: [],
      });
      productId = prod.id;

      const res = await api.api.v1.orders.post(
        { items: [{ product_id: productId, quantity: 3 }] },
        {
          headers: {
            ...bearerAuthHeader(token),
            "idempotency-key": `pay-comp-${suffix}`,
          },
        },
      );
      expect(res.status).toBe(503);

      const prodAfter = await products.findById(productId);
      expect(prodAfter?.quantity).toBe(5);
      expect(prodAfter?.sold).toBe(0);

      const storedOrders = await db
        .select()
        .from(ordersTable)
        .where(eq(ordersTable.userId, userId));
      expect(storedOrders.length).toBe(1);
      expect(storedOrders[0]?.status).toBe("cancelled");
      expect(storedOrders[0]?.paymentStatus).toBe("failed");
      expect(storedOrders[0]?.cancelledAt).not.toBeNull();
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
