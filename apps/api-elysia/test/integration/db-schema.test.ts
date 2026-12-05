import { describe, expect, it } from "bun:test";
import { sql } from "drizzle-orm";
import type { RowDataPacket } from "mysql2/promise";
import { createDb } from "../../src/db";

interface TableNameRow extends RowDataPacket {
  table_name: string;
}

interface IndexNameRow extends RowDataPacket {
  index_name: string;
}

const databaseUrl =
  process.env.DATABASE_URL ?? "mysql://app:app@127.0.0.1:3306/ecommerce";

describe("Integration: MySQL schema & migrations", () => {
  it("has all 13 migrated tables and benchmark product index", async () => {
    const { db, pool } = createDb(databaseUrl, 1);

    try {
      const [tableRows] = await pool.query<TableNameRow[]>(
        `SELECT table_name AS table_name
         FROM information_schema.tables
         WHERE table_schema = DATABASE()
           AND table_type = 'BASE TABLE'
         ORDER BY table_name`,
      );

      const names = tableRows.map((row) => row.table_name);
      for (const expected of [
        "cart_items",
        "carts",
        "categories",
        "coupon_redemptions",
        "coupons",
        "order_items",
        "orders",
        "outbox",
        "processed_events",
        "products",
        "refresh_tokens",
        "reviews",
        "users",
      ]) {
        expect(names).toContain(expected);
      }

      const [indexRows] = await pool.query<IndexNameRow[]>(
        `SELECT DISTINCT index_name AS index_name
         FROM information_schema.statistics
         WHERE table_schema = DATABASE()
           AND table_name = 'products'`,
      );
      expect(indexRows.map((r) => r.index_name)).toContain(
        "idx_products_category_active_id",
      );

      const [ping] = await db.execute(sql`SELECT 1 AS ok`);
      expect(ping).toBeDefined();
    } finally {
      await pool.end();
    }
  });
});
