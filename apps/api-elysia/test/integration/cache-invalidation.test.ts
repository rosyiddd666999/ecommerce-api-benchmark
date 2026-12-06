import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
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
import { createDb } from "../../src/db";
import { users as usersTable } from "../../src/db/schema/auth";
import {
  categories as categoriesTable,
  products as productsTable,
} from "../../src/db/schema/catalog";
import { createRedisClient } from "../../src/redis/client";
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Redis cache invalidation on category and product writes", () => {
  it("immediately serves updated prices, category names, and soft-deletes over Redis cache", async () => {
    const config = loadIntegrationConfig();
    const { db, pool } = createDb(config.database.url, 2);
    const redis = createRedisClient({
      url: config.redis.url,
      password: config.redis.password,
    });
    const keyPrefix = `catalog:inv:${crypto.randomUUID()}`;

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
    const productCache = createProductCache({
      store: new RedisCacheStore(redis),
      keyPrefix,
    });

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
    });
    const api = createTestClient(app);

    const suffix = crypto.randomUUID().slice(0, 8);
    let adminId = 0;
    let categoryId = 0;
    let productId = 0;

    try {
      const [adminInsert] = await db.insert(usersTable).values({
        name: "Cache Admin",
        email: `cache-inv-admin-${suffix}@example.com`,
        passwordHash: await hashPassword("AdminHorseBattery1!"),
        role: "admin",
        active: true,
        addresses: [],
      });
      adminId = Number(adminInsert.insertId);
      const adminToken = await jwt.signAccessToken({
        userId: adminId,
        role: "admin",
        sid: `inv-sid-${suffix}`,
      });

      const catRes = await api.api.v1.categories.post(
        { name: `Cat Before ${suffix}` },
        { headers: bearerAuthHeader(adminToken) },
      );
      categoryId = catRes.data?.data.id ?? 0;

      const prodRes = await api.api.v1.products.post(
        {
          title: `Prod ${suffix}`,
          description: "Product for Redis write-invalidation verification.",
          price: 300_000,
          quantity: 15,
          category_id: categoryId,
        },
        { headers: bearerAuthHeader(adminToken) },
      );
      productId = prodRes.data?.data.id ?? 0;

      // Populate Redis caches
      const warmList = await api.api.v1.products.get({
        query: { category_id: categoryId },
      });
      const warmDetail = await api.api.v1.products({ id: productId }).get();
      expect(warmList.data?.data[0]?.price).toBe(300_000);
      expect(warmDetail.data?.data.category.name).toBe(`Cat Before ${suffix}`);

      // Update product price -> cache invalidated cleanly
      await api.api.v1
        .products({ id: productId })
        .patch({ price: 450_000 }, { headers: bearerAuthHeader(adminToken) });
      const detAfterProd = await api.api.v1.products({ id: productId }).get();
      expect(detAfterProd.data?.data.price).toBe(450_000);

      // Update category name -> catalog epoch bumps cleanly
      await api.api.v1
        .categories({ id: categoryId })
        .patch(
          { name: `Cat After ${suffix}` },
          { headers: bearerAuthHeader(adminToken) },
        );
      const detAfterCat = await api.api.v1.products({ id: productId }).get();
      expect(detAfterCat.data?.data.category.name).toBe(`Cat After ${suffix}`);

      // Soft delete product -> detail & list immediately reflect removal
      await api.api.v1
        .products({ id: productId })
        .delete(undefined, { headers: bearerAuthHeader(adminToken) });
      const listAfterDel = await api.api.v1.products.get({
        query: { category_id: categoryId },
      });
      const detAfterDel = await api.api.v1.products({ id: productId }).get();
      expect(listAfterDel.data?.data).toHaveLength(0);
      expect(detAfterDel.status).toBe(404);
    } finally {
      if (productId > 0) {
        await db.delete(productsTable).where(eq(productsTable.id, productId));
      }
      if (categoryId > 0) {
        await db
          .delete(categoriesTable)
          .where(eq(categoriesTable.id, categoryId));
      }
      if (adminId > 0) {
        await db.delete(usersTable).where(eq(usersTable.id, adminId));
      }
      const keys = await redis.keys(`${keyPrefix}:*`);
      if (keys.length > 0) {
        await redis.del(...keys);
      }
      await Promise.allSettled([pool.end(), redis.quit()]);
    }
  });
});
