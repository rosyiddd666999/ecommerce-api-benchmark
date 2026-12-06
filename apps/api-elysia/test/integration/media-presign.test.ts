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
import { createDb } from "../../src/db";
import { users as usersTable } from "../../src/db/schema/auth";
import {
  categories as categoriesTable,
  products as productsTable,
} from "../../src/db/schema/catalog";
import { BunS3MediaStorage } from "../../src/media/storage";
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: MinIO presigned PUT upload flow", () => {
  it("presigns PUT URL against MinIO, uploads real WebP bytes, and verifies object metadata", async () => {
    const config = loadIntegrationConfig();
    const { db, pool } = createDb(config.database.url, 2);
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
        mediaStorage,
        publicAssetBaseUrl: config.s3.publicUrl,
      },
    });
    const api = createTestClient(app);

    const suffix = crypto.randomUUID().slice(0, 8);
    let adminId = 0;
    let categoryId = 0;
    let productId = 0;
    let uploadedKey = "";

    try {
      const [adminInsert] = await db.insert(usersTable).values({
        name: "Media Integration Admin",
        email: `media-int-${suffix}@example.com`,
        passwordHash: await hashPassword("AdminHorseBattery1!"),
        role: "admin",
        active: true,
        addresses: [],
      });
      adminId = Number(adminInsert.insertId);
      const adminToken = await jwt.signAccessToken({
        userId: adminId,
        role: "admin",
        sid: `media-sid-${suffix}`,
      });

      const cat = await categories.create({ name: `Media Cat ${suffix}` });
      categoryId = cat.id;

      const prod = await products.create({
        title: `Media Prod ${suffix}`,
        description: "Product for real MinIO presigned PUT upload test.",
        price: 750_000,
        quantity: 5,
        categoryId,
      });
      productId = prod.id;

      const presignRes = await api.api.v1
        .products({ id: productId })
        .images.presign.post(
          { content_type: "image/webp", file_name: "cover.webp" },
          { headers: bearerAuthHeader(adminToken) },
        );
      expect(presignRes.status).toBe(200);
      const uploadUrl = presignRes.data?.data.upload_url ?? "";
      uploadedKey = presignRes.data?.data.object_key ?? "";
      expect(uploadUrl.length).toBeGreaterThan(20);

      const sampleBytes = new TextEncoder().encode("RIFF\x00\x00\x00\x00WEBP");
      const putRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "image/webp" },
        body: sampleBytes,
      });
      expect(putRes.status).toBe(200);

      const stat = await mediaStorage.statObject(uploadedKey);
      expect(stat).not.toBeNull();
      expect(stat?.size).toBe(sampleBytes.byteLength);
      expect(stat?.type).toBe("image/webp");
    } finally {
      if (uploadedKey) {
        await mediaStorage.deleteObject(uploadedKey);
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
      await pool.end();
    }
  });
});
