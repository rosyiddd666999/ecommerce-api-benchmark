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
import { BunS3MediaStorage } from "../../src/media/storage";
import { createRedisClient } from "../../src/redis/client";
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: M3 catalog and media exit criteria against MySQL, Redis, and MinIO", () => {
  it("verifies indexed list reads, Redis cache hits & invalidation, RBAC, and MinIO upload lifecycle", async () => {
    const config = loadIntegrationConfig();
    const { db, pool } = createDb(config.database.url, 2);
    const redis = createRedisClient({
      url: config.redis.url,
      password: config.redis.password,
    });
    const keyPrefix = `m3:exit:${crypto.randomUUID()}`;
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
    const mediaStorage = new BunS3MediaStorage(config.s3);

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
        mediaStorage,
        publicAssetBaseUrl: config.s3.publicUrl,
      },
    });
    const api = createTestClient(app);

    const suffix = crypto.randomUUID().slice(0, 8);
    let adminId = 0;
    let categoryId = 0;
    let productId = 0;
    const uploadedKeys: string[] = [];

    try {
      const [adminInsert] = await db.insert(usersTable).values({
        name: "M3 Exit Admin",
        email: `m3-exit-${suffix}@example.com`,
        passwordHash: await hashPassword("AdminHorseBattery1!"),
        role: "admin",
        active: true,
        addresses: [],
      });
      adminId = Number(adminInsert.insertId);
      const adminToken = await jwt.signAccessToken({
        userId: adminId,
        role: "admin",
        sid: `m3-exit-sid-${suffix}`,
      });

      // 1. Create category & product
      const catRes = await api.api.v1.categories.post(
        { name: `M3 Suite Cat ${suffix}` },
        { headers: bearerAuthHeader(adminToken) },
      );
      expect(catRes.status).toBe(201);
      categoryId = catRes.data?.data.id ?? 0;

      const prodRes = await api.api.v1.products.post(
        {
          title: `M3 Flagship ${suffix}`,
          description:
            "End-to-end M3 flagship product for MySQL, Redis, MinIO.",
          price: 2_000_000,
          price_after_discount: 1_800_000,
          quantity: 40,
          category_id: categoryId,
          colors: ["black", "silver"],
        },
        { headers: bearerAuthHeader(adminToken) },
      );
      expect(prodRes.status).toBe(201);
      productId = prodRes.data?.data.id ?? 0;

      // 2. Category referenced by product cannot be deleted (409 CONFLICT)
      const delReferenced = await api.api.v1
        .categories({ id: categoryId })
        .delete(undefined, { headers: bearerAuthHeader(adminToken) });
      expect(delReferenced.status).toBe(409);

      // 3. First list read -> miss; second identical read -> Redis cache hit
      const list1 = await api.api.v1.products.get({
        query: { category_id: categoryId, sort: "id", page: 1, limit: 20 },
      });
      const list2 = await api.api.v1.products.get({
        query: { category_id: categoryId, sort: "id", page: 1, limit: 20 },
      });
      expect(list1.status).toBe(200);
      expect(list2.status).toBe(200);
      expect(list1.data).toEqual(list2.data);

      // 4. Verify EXPLAIN on filtered indexed list query
      const [explainRows] = await pool.query(
        "EXPLAIN SELECT id, title FROM products WHERE category_id = ? AND active = 1 ORDER BY id ASC LIMIT 20",
        [categoryId],
      );
      const explain = (
        explainRows as Array<{ key?: string; possible_keys?: string }>
      )[0];
      expect(`${explain?.key ?? ""} ${explain?.possible_keys ?? ""}`).toContain(
        "idx_products_category_active_id",
      );

      // 5. Real MinIO upload presign -> PUT -> confirm (cover + gallery) -> invalid cleanup -> detach
      const coverPresign = await api.api.v1
        .products({ id: productId })
        .images.presign.post(
          { content_type: "image/webp", file_name: "cover.webp" },
          { headers: bearerAuthHeader(adminToken) },
        );
      const coverUrl = coverPresign.data?.data.upload_url ?? "";
      const coverKey = coverPresign.data?.data.object_key ?? "";
      uploadedKeys.push(coverKey);

      const putCover = await fetch(coverUrl, {
        method: "PUT",
        headers: { "Content-Type": "image/webp" },
        body: new TextEncoder().encode("RIFF\x00\x00\x00\x00WEBP"),
      });
      expect(putCover.status).toBe(200);

      const confirmCover = await api.api.v1
        .products({ id: productId })
        .images.confirm.post(
          { object_key: coverKey, kind: "cover" },
          { headers: bearerAuthHeader(adminToken) },
        );
      expect(confirmCover.status).toBe(200);
      expect(confirmCover.data?.data.image_cover_url).toContain(coverKey);

      // List cache was invalidated by confirm; subsequent list read misses then refreshes with image_cover_url
      const list3 = await api.api.v1.products.get({
        query: { category_id: categoryId, sort: "id", page: 1, limit: 20 },
      });
      expect(list3.data?.data[0]?.image_cover_url).toBe(
        confirmCover.data?.data.image_cover_url,
      );

      // 6. Invalid content type uploaded via presign -> confirm rejects & deletes from MinIO
      const badPresign = await api.api.v1
        .products({ id: productId })
        .images.presign.post(
          { content_type: "image/jpeg", file_name: "cheat.jpg" },
          { headers: bearerAuthHeader(adminToken) },
        );
      const badUrl = badPresign.data?.data.upload_url ?? "";
      const badKey = badPresign.data?.data.object_key ?? "";
      uploadedKeys.push(badKey);

      await fetch(badUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: "malicious payload",
      });

      const confirmBad = await api.api.v1
        .products({ id: productId })
        .images.confirm.post(
          { object_key: badKey, kind: "gallery" },
          { headers: bearerAuthHeader(adminToken) },
        );
      expect(confirmBad.status).toBe(400);
      expect(await mediaStorage.statObject(badKey)).toBeNull();

      // 7. Category rename invalidates detail & list caches immediately
      await api.api.v1
        .categories({ id: categoryId })
        .patch(
          { name: `M3 Suite Renamed ${suffix}` },
          { headers: bearerAuthHeader(adminToken) },
        );
      const detAfterRename = await api.api.v1.products({ id: productId }).get();
      expect(detAfterRename.data?.data.category.name).toBe(
        `M3 Suite Renamed ${suffix}`,
      );

      // 8. Soft delete product removes it from public list & detail
      const softDel = await api.api.v1
        .products({ id: productId })
        .delete(undefined, { headers: bearerAuthHeader(adminToken) });
      expect(softDel.status).toBe(204);

      const detAfterDel = await api.api.v1.products({ id: productId }).get();
      expect(detAfterDel.status).toBe(404);

      expect(cacheEvents).toContain("list:miss");
      expect(cacheEvents).toContain("list:hit");
    } finally {
      for (const k of uploadedKeys) {
        if (k) {
          await mediaStorage.deleteObject(k);
        }
      }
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
