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

describe("Integration: MinIO image confirm and detach flow", () => {
  it("confirms real MinIO upload onto product, rejects & deletes wrong content type, and detaches key cleanly", async () => {
    const config = loadIntegrationConfig();
    const { db, pool } = createDb(config.database.url, 2);
    const redis = createRedisClient({
      url: config.redis.url,
      password: config.redis.password,
    });
    const keyPrefix = `media:int:${crypto.randomUUID()}`;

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
    const keysToCleanup: string[] = [];

    try {
      const [adminInsert] = await db.insert(usersTable).values({
        name: "Confirm Int Admin",
        email: `confirm-int-${suffix}@example.com`,
        passwordHash: await hashPassword("AdminHorseBattery1!"),
        role: "admin",
        active: true,
        addresses: [],
      });
      adminId = Number(adminInsert.insertId);
      const adminToken = await jwt.signAccessToken({
        userId: adminId,
        role: "admin",
        sid: `confirm-sid-${suffix}`,
      });

      const cat = await categories.create({ name: `Confirm Cat ${suffix}` });
      categoryId = cat.id;

      const prod = await products.create({
        title: `Confirm Prod ${suffix}`,
        description: "Product for live MinIO upload confirm and remove checks.",
        price: 900_000,
        quantity: 8,
        categoryId,
      });
      productId = prod.id;

      // 1. Presign and upload valid image/webp -> confirm -> populates image_cover_url
      const presignOk = await api.api.v1
        .products({ id: productId })
        .images.presign.post(
          { content_type: "image/webp", file_name: "cover.webp" },
          { headers: bearerAuthHeader(adminToken) },
        );
      const okUrl = presignOk.data?.data.upload_url ?? "";
      const okKey = presignOk.data?.data.object_key ?? "";
      keysToCleanup.push(okKey);

      const putOk = await fetch(okUrl, {
        method: "PUT",
        headers: { "Content-Type": "image/webp" },
        body: new TextEncoder().encode("RIFF\x00\x00\x00\x00WEBP"),
      });
      expect(putOk.status).toBe(200);

      const confirmOk = await api.api.v1
        .products({ id: productId })
        .images.confirm.post(
          { object_key: okKey, kind: "cover" },
          { headers: bearerAuthHeader(adminToken) },
        );
      expect(confirmOk.status).toBe(200);
      expect(confirmOk.data?.data.image_cover_url).toBe(
        `${config.s3.publicUrl.replace(/\/+$/, "")}/${okKey}`,
      );

      // Public read reflects updated cover URL
      const readProd = await api.api.v1.products({ id: productId }).get();
      expect(readProd.data?.data.image_cover_url).toBe(
        confirmOk.data?.data.image_cover_url,
      );

      // 2. Presign URL but client cheats and uploads text/plain -> confirm rejects and deletes object in MinIO
      const presignCheat = await api.api.v1
        .products({ id: productId })
        .images.presign.post(
          { content_type: "image/png", file_name: "fake.png" },
          { headers: bearerAuthHeader(adminToken) },
        );
      const cheatUrl = presignCheat.data?.data.upload_url ?? "";
      const cheatKey = presignCheat.data?.data.object_key ?? "";
      keysToCleanup.push(cheatKey);

      const putCheat = await fetch(cheatUrl, {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body: "not really a png",
      });
      expect(putCheat.status).toBe(200);

      const confirmCheat = await api.api.v1
        .products({ id: productId })
        .images.confirm.post(
          { object_key: cheatKey, kind: "gallery" },
          { headers: bearerAuthHeader(adminToken) },
        );
      expect(confirmCheat.status).toBe(400);
      expect(await mediaStorage.statObject(cheatKey)).toBeNull();

      // 3. Remove cover -> image_cover_url becomes null while object remains in MinIO
      const removeRes = await api.api.v1
        .products({ id: productId })
        .images.delete(
          { object_key: okKey },
          { headers: bearerAuthHeader(adminToken) },
        );
      expect(removeRes.status).toBe(200);
      expect(removeRes.data?.data.image_cover_url).toBeNull();
      expect(await mediaStorage.statObject(okKey)).not.toBeNull();
    } finally {
      for (const k of keysToCleanup) {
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
