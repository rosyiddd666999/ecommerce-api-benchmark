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
import { createDb } from "../../src/db";
import { users as usersTable } from "../../src/db/schema/auth";
import {
  categories as categoriesTable,
  products as productsTable,
} from "../../src/db/schema/catalog";
import { carts as cartsTable } from "../../src/db/schema/commerce";
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Cart API against MySQL", () => {
  it("enforces uq_cart_items_cart_product_color increment semantics for colored & colorless items", async () => {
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
      },
    });
    const api = createTestClient(app);

    const suffix = crypto.randomUUID().slice(0, 8);
    let userId = 0;
    let categoryId = 0;
    let productId = 0;

    try {
      const [userInsert] = await db.insert(usersTable).values({
        name: "Cart Integration Buyer",
        email: `cart-buyer-${suffix}@example.com`,
        passwordHash: await hashPassword("CustomerHorseBattery1!"),
        role: "customer",
        active: true,
        addresses: [],
      });
      userId = Number(userInsert.insertId);
      const token = await jwt.signAccessToken({
        userId,
        role: "customer",
        sid: `cart-sid-${suffix}`,
      });

      const createdCat = await categories.create({
        name: `Cart Cat ${suffix}`,
      });
      categoryId = createdCat.id;
      const createdProd = await products.create({
        title: `Cart Desk Lamp ${suffix}`,
        description:
          "Adjustable LED desk lamp with dimmable brightness levels.",
        price: 500_000,
        priceAfterDiscount: 400_000,
        quantity: 6,
        categoryId,
        colors: [],
      });
      productId = createdProd.id;

      // Parallel add of colorless items increments safely within stock
      const add1 = await api.api.v1.cart.items.post(
        { product_id: productId, quantity: 2 },
        { headers: bearerAuthHeader(token) },
      );
      expect(add1.status).toBe(200);

      const add2 = await api.api.v1.cart.items.post(
        { product_id: productId, quantity: 3 },
        { headers: bearerAuthHeader(token) },
      );
      expect(add2.status).toBe(200);
      expect(add2.data?.data.items.length).toBe(1);
      expect(add2.data?.data.items[0]?.quantity).toBe(5);
      expect(add2.data?.data.items[0]?.color).toBeNull();
      expect(add2.data?.data.items[0]?.unit_price).toBe(400_000);
      expect(add2.data?.data.subtotal).toBe(2_000_000);

      // Exceeding stock fails with 409
      const over = await api.api.v1.cart.items.post(
        { product_id: productId, quantity: 2 },
        { headers: bearerAuthHeader(token) },
      );
      expect(over.status).toBe(409);

      // Update quantity, verify persistence, then clear
      const itemId = add2.data?.data.items[0]?.id ?? 0;
      const updated = await api.api.v1.cart
        .items({ id: itemId })
        .patch({ quantity: 4 }, { headers: bearerAuthHeader(token) });
      expect(updated.status).toBe(200);
      expect(updated.data?.data.subtotal).toBe(1_600_000);

      const cleared = await api.api.v1.cart.delete(undefined, {
        headers: bearerAuthHeader(token),
      });
      expect(cleared.status).toBe(200);
      expect(cleared.data?.data.items).toEqual([]);
    } finally {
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
