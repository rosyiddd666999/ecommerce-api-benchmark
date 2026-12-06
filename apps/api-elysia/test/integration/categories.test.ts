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
  products,
} from "../../src/db/schema/catalog";
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Category CRUD against MySQL", () => {
  it("persists categories, enforces duplicate conflict, and rejects deleting categories referenced by products", async () => {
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
        products: new MySqlProductRepository(db),
        publicAssetBaseUrl: config.s3.publicUrl,
      },
    });
    const api = createTestClient(app);

    const suffix = crypto.randomUUID().slice(0, 8);
    let adminId = 0;
    const createdCategoryIds: number[] = [];
    let createdProductId = 0;

    try {
      const [adminInsert] = await db.insert(usersTable).values({
        name: "Category Admin",
        email: `cat-admin-${suffix}@example.com`,
        passwordHash: await hashPassword("AdminHorseBattery1!"),
        role: "admin",
        active: true,
        addresses: [],
      });
      adminId = Number(adminInsert.insertId);
      const adminToken = await jwt.signAccessToken({
        userId: adminId,
        role: "admin",
        sid: `cat-sid-${suffix}`,
      });

      // Create 2 categories with colliding slug
      const c1 = await api.api.v1.categories.post(
        { name: `Gadget ${suffix}`, image_key: `categories/${suffix}.webp` },
        { headers: bearerAuthHeader(adminToken) },
      );
      expect(c1.status).toBe(201);
      const c1Id = c1.data?.data.id ?? 0;
      createdCategoryIds.push(c1Id);

      const c2 = await api.api.v1.categories.post(
        { name: `Gadget  ${suffix}` },
        { headers: bearerAuthHeader(adminToken) },
      );
      expect(c2.status).toBe(201);
      const c2Id = c2.data?.data.id ?? 0;
      createdCategoryIds.push(c2Id);
      expect(c2.data?.data.slug).toBe(`gadget-${suffix}-2`);

      // Duplicate name rejected with 409
      const dup = await api.api.v1.categories.post(
        { name: `Gadget ${suffix}` },
        { headers: bearerAuthHeader(adminToken) },
      );
      expect(dup.status).toBe(409);

      // Attach a product to c1 -> DELETE c1 must fail with 409 CONFLICT
      const [prodInsert] = await db.insert(products).values({
        categoryId: c1Id,
        title: `Test Product ${suffix}`,
        slug: `test-product-${suffix}`,
        description: "A sufficiently long product description for FK test.",
        price: 150_000,
        quantity: 5,
      });
      createdProductId = Number(prodInsert.insertId);

      const delReferenced = await api.api.v1
        .categories({ id: c1Id })
        .delete(undefined, { headers: bearerAuthHeader(adminToken) });
      expect(delReferenced.status).toBe(409);

      // Unreferenced c2 deletes cleanly (204)
      const delOk = await api.api.v1
        .categories({ id: c2Id })
        .delete(undefined, { headers: bearerAuthHeader(adminToken) });
      expect(delOk.status).toBe(204);
    } finally {
      if (createdProductId > 0) {
        await db.delete(products).where(eq(products.id, createdProductId));
      }
      for (const id of createdCategoryIds) {
        await db.delete(categoriesTable).where(eq(categoriesTable.id, id));
      }
      if (adminId > 0) {
        await db.delete(usersTable).where(eq(usersTable.id, adminId));
      }
      await pool.end();
    }
  });
});
