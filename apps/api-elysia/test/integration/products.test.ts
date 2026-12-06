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
import { MySqlUserRepository } from "../../src/users/repository";
import { bearerAuthHeader, createTestClient } from "../helpers/api-client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Product CRUD and indexed filtering against MySQL", () => {
  it("creates, lists, filters, updates, soft-deletes products and verifies category_active_id index", async () => {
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
    });
    const api = createTestClient(app);

    const suffix = crypto.randomUUID().slice(0, 8);
    let adminId = 0;
    let categoryId = 0;
    const createdProductIds: number[] = [];

    try {
      const [adminInsert] = await db.insert(usersTable).values({
        name: "Product Admin",
        email: `prod-admin-${suffix}@example.com`,
        passwordHash: await hashPassword("AdminHorseBattery1!"),
        role: "admin",
        active: true,
        addresses: [],
      });
      adminId = Number(adminInsert.insertId);
      const adminToken = await jwt.signAccessToken({
        userId: adminId,
        role: "admin",
        sid: `prod-sid-${suffix}`,
      });

      const cat = await categories.create({ name: `Peripherals ${suffix}` });
      categoryId = cat.id;

      const p1 = await api.api.v1.products.post(
        {
          title: `Mechanical Keyboard ${suffix}`,
          description: "Hot-swappable mechanical keyboard with aluminum frame.",
          price: 1_500_000,
          price_after_discount: 1_250_000,
          quantity: 25,
          category_id: categoryId,
          colors: ["black", "silver"],
        },
        { headers: bearerAuthHeader(adminToken) },
      );
      expect(p1.status).toBe(201);
      const p1Id = p1.data?.data.id ?? 0;
      createdProductIds.push(p1Id);

      const p2 = await api.api.v1.products.post(
        {
          title: `Wireless Mouse ${suffix}`,
          description: "Lightweight wireless gaming mouse with optical sensor.",
          price: 900_000,
          quantity: 40,
          category_id: categoryId,
        },
        { headers: bearerAuthHeader(adminToken) },
      );
      expect(p2.status).toBe(201);
      const p2Id = p2.data?.data.id ?? 0;
      createdProductIds.push(p2Id);

      const listRes = await api.api.v1.products.get({
        query: {
          category_id: categoryId,
          sort: "price",
          page: 1,
          limit: 20,
        },
      });
      expect(listRes.status).toBe(200);
      expect(listRes.data?.data.map((p) => p.id)).toEqual([p2Id, p1Id]);

      const searchRes = await api.api.v1.products.get({
        query: {
          q: `Keyboard ${suffix}`,
        },
      });
      expect(searchRes.status).toBe(200);
      expect(searchRes.data?.data.map((p) => p.id)).toEqual([p1Id]);

      const [explainRows] = await pool.query(
        "EXPLAIN SELECT id, title FROM products WHERE category_id = ? AND active = 1 ORDER BY id ASC LIMIT 20",
        [categoryId],
      );
      const explain = (
        explainRows as Array<{ key?: string; possible_keys?: string }>
      )[0];
      const usedOrPossible = `${explain?.key ?? ""} ${explain?.possible_keys ?? ""}`;
      expect(usedOrPossible).toContain("idx_products_category_active_id");

      const patchRes = await api.api.v1
        .products({ id: p2Id })
        .patch(
          { price: 850_000, quantity: 35 },
          { headers: bearerAuthHeader(adminToken) },
        );
      expect(patchRes.status).toBe(200);
      expect(patchRes.data?.data.price).toBe(850_000);

      const delRes = await api.api.v1
        .products({ id: p2Id })
        .delete(undefined, { headers: bearerAuthHeader(adminToken) });
      expect(delRes.status).toBe(204);

      const publicGet = await api.api.v1.products({ id: p2Id }).get();
      expect(publicGet.status).toBe(404);
    } finally {
      for (const id of createdProductIds) {
        await db.delete(productsTable).where(eq(productsTable.id, id));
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
