import { sql } from "drizzle-orm";
import type { Pool, RowDataPacket } from "mysql2/promise";
import type { Database } from "../index";
import { categories, coupons, products, users } from "../schema";
import {
  buildSeedDataset,
  DEFAULT_CUSTOMER_PASSWORD,
  hashSeedPassword,
  type SeedProfile,
} from "./data";

export interface SeedCounts {
  categories: number;
  products: number;
  users: number;
  coupons: number;
}

export interface ExplainRow extends RowDataPacket {
  id: number;
  select_type: string;
  table: string;
  type: string;
  possible_keys: string | null;
  key: string | null;
  Extra: string | null;
}

async function upsertInBatches<T>(
  rows: T[],
  batchSize: number,
  handler: (batch: T[]) => Promise<void>,
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    await handler(rows.slice(offset, offset + batchSize));
  }
}

export async function seedDatabase(
  db: Database,
  pool: Pool,
  profile: SeedProfile,
): Promise<SeedCounts> {
  const adminEmail = process.env.ADMIN_EMAIL ?? "admin@example.com";
  const adminPassword = process.env.ADMIN_PASSWORD ?? "AdminPassword123!";

  // Compute Argon2id hashes once and reuse across seeded users for fast seeding.
  const [adminPasswordHash, customerPasswordHash] = await Promise.all([
    hashSeedPassword(adminPassword),
    hashSeedPassword(DEFAULT_CUSTOMER_PASSWORD),
  ]);

  const dataset = buildSeedDataset({
    profile,
    adminEmail,
    adminPasswordHash,
    customerPasswordHash,
  });

  await upsertInBatches(dataset.categories, 250, async (batch) => {
    await db
      .insert(categories)
      .values(batch)
      .onDuplicateKeyUpdate({
        set: {
          name: sql`VALUES(${categories.name})`,
          slug: sql`VALUES(${categories.slug})`,
          imageKey: sql`VALUES(${categories.imageKey})`,
        },
      });
  });

  await upsertInBatches(dataset.users, 250, async (batch) => {
    await db
      .insert(users)
      .values(batch)
      .onDuplicateKeyUpdate({
        set: {
          name: sql`VALUES(${users.name})`,
          email: sql`VALUES(${users.email})`,
          phone: sql`VALUES(${users.phone})`,
          passwordHash: sql`VALUES(${users.passwordHash})`,
          role: sql`VALUES(${users.role})`,
          active: sql`VALUES(${users.active})`,
          addresses: sql`VALUES(${users.addresses})`,
        },
      });
  });

  await upsertInBatches(dataset.products, 500, async (batch) => {
    await db
      .insert(products)
      .values(batch)
      .onDuplicateKeyUpdate({
        set: {
          categoryId: sql`VALUES(${products.categoryId})`,
          title: sql`VALUES(${products.title})`,
          slug: sql`VALUES(${products.slug})`,
          description: sql`VALUES(${products.description})`,
          price: sql`VALUES(${products.price})`,
          priceAfterDiscount: sql`VALUES(${products.priceAfterDiscount})`,
          quantity: sql`VALUES(${products.quantity})`,
          colors: sql`VALUES(${products.colors})`,
          imageCoverKey: sql`VALUES(${products.imageCoverKey})`,
          images: sql`VALUES(${products.images})`,
          active: sql`VALUES(${products.active})`,
        },
      });
  });

  await upsertInBatches(dataset.coupons, 100, async (batch) => {
    await db
      .insert(coupons)
      .values(batch)
      .onDuplicateKeyUpdate({
        set: {
          code: sql`VALUES(${coupons.code})`,
          type: sql`VALUES(${coupons.type})`,
          value: sql`VALUES(${coupons.value})`,
          minPurchase: sql`VALUES(${coupons.minPurchase})`,
          maxDiscount: sql`VALUES(${coupons.maxDiscount})`,
          quota: sql`VALUES(${coupons.quota})`,
          perUserLimit: sql`VALUES(${coupons.perUserLimit})`,
          startsAt: sql`VALUES(${coupons.startsAt})`,
          expiresAt: sql`VALUES(${coupons.expiresAt})`,
          active: sql`VALUES(${coupons.active})`,
          createdBy: sql`VALUES(${coupons.createdBy})`,
        },
      });
  });

  if (profile.analyzeTables) {
    await pool.query("ANALYZE TABLE categories, products, users, coupons");
  }

  return getSeedCounts(pool);
}

export async function getSeedCounts(pool: Pool): Promise<SeedCounts> {
  const [rows] = await pool.query<
    Array<
      RowDataPacket & {
        categories_count: number;
        products_count: number;
        users_count: number;
        coupons_count: number;
      }
    >
  >(`
    SELECT
      (SELECT COUNT(*) FROM categories) AS categories_count,
      (SELECT COUNT(*) FROM products) AS products_count,
      (SELECT COUNT(*) FROM users) AS users_count,
      (SELECT COUNT(*) FROM coupons) AS coupons_count
  `);

  const row = rows[0];
  return {
    categories: Number(row?.categories_count ?? 0),
    products: Number(row?.products_count ?? 0),
    users: Number(row?.users_count ?? 0),
    coupons: Number(row?.coupons_count ?? 0),
  };
}

export async function explainBenchmarkProductList(
  pool: Pool,
  categoryId = 1,
): Promise<ExplainRow | undefined> {
  const [rows] = await pool.query<ExplainRow[]>(
    `EXPLAIN SELECT id, title, slug, price, price_after_discount, image_cover_key,
            category_id, ratings_average, ratings_quantity, quantity
     FROM products
     WHERE category_id = ? AND active = 1
     ORDER BY id
     LIMIT 20 OFFSET 0`,
    [categoryId],
  );
  return rows[0];
}
