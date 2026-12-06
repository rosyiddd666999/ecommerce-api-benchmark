import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { createApp } from "../../src/app";
import { createJwtService } from "../../src/auth/jwt";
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
import {
  categories as categoriesTable,
  products as productsTable,
} from "../../src/db/schema/catalog";
import { createRedisClient } from "../../src/redis/client";
import { MySqlUserRepository } from "../../src/users/repository";
import { createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Redis product cache-aside", () => {
  it("populates Redis on first read and serves subsequent list/detail requests from Redis cache", async () => {
    const config = loadIntegrationConfig();
    const { db, pool } = createDb(config.database.url, 2);
    const redis = createRedisClient({
      url: config.redis.url,
      password: config.redis.password,
    });
    const keyPrefix = `catalog:int:${crypto.randomUUID()}`;
    const cacheEvents: string[] = [];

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
      onCacheEvent: (event, scope) => cacheEvents.push(`${scope}:${event}`),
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
    let categoryId = 0;
    let productId = 0;

    try {
      const cat = await categories.create({ name: `Cache Cat ${suffix}` });
      categoryId = cat.id;

      const prod = await products.create({
        title: `Cache Product ${suffix}`,
        description: "Integration test product for Redis cache-aside hits.",
        price: 550_000,
        quantity: 12,
        categoryId,
      });
      productId = prod.id;

      // First request -> miss + populate Redis
      const list1 = await api.api.v1.products.get({
        query: { category_id: categoryId },
      });
      const det1 = await api.api.v1.products({ id: productId }).get();
      expect(list1.status).toBe(200);
      expect(det1.status).toBe(200);

      // Verify Redis key exists for detail
      const rawDetail = await redis.get(
        `${keyPrefix}:c0:products:detail:${productId}`,
      );
      expect(rawDetail).not.toBeNull();

      // Second request -> Redis hit
      const list2 = await api.api.v1.products.get({
        query: { category_id: categoryId },
      });
      const det2 = await api.api.v1.products({ id: productId }).get();
      expect(list2.status).toBe(200);
      expect(det2.status).toBe(200);
      expect(list2.data).toEqual(list1.data);
      expect(det2.data).toEqual(det1.data);

      expect(cacheEvents).toEqual([
        "list:miss",
        "detail:miss",
        "list:hit",
        "detail:hit",
      ]);
    } finally {
      if (productId > 0) {
        await db.delete(productsTable).where(eq(productsTable.id, productId));
      }
      if (categoryId > 0) {
        await db
          .delete(categoriesTable)
          .where(eq(categoriesTable.id, categoryId));
      }
      const keys = await redis.keys(`${keyPrefix}:*`);
      if (keys.length > 0) {
        await redis.del(...keys);
      }
      await Promise.allSettled([pool.end(), redis.quit()]);
    }
  });
});
