import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { createDb } from "../../src/db";
import { users } from "../../src/db/schema";
import { TEST_SEED_PROFILE } from "../../src/db/seed/data";
import {
  explainBenchmarkProductList,
  getSeedCounts,
  seedDatabase,
} from "../../src/db/seed/runner";

const databaseUrl =
  process.env.DATABASE_URL ?? "mysql://root:root@127.0.0.1:3306/app_test";

describe("Integration: deterministic seed & EXPLAIN", () => {
  it("is idempotent and verifies admin password + product index plan", async () => {
    const { db, pool } = createDb(databaseUrl, 2);

    try {
      const firstCounts = await seedDatabase(db, pool, TEST_SEED_PROFILE);
      const secondCounts = await seedDatabase(db, pool, TEST_SEED_PROFILE);
      const currentCounts = await getSeedCounts(pool);

      expect(firstCounts.categories).toBeGreaterThanOrEqual(3);
      expect(firstCounts.products).toBeGreaterThanOrEqual(20);
      expect(firstCounts.users).toBeGreaterThanOrEqual(5);
      expect(firstCounts.coupons).toBeGreaterThanOrEqual(2);
      expect(secondCounts).toEqual(firstCounts);
      expect(currentCounts).toEqual(firstCounts);

      const [admin] = await db
        .select({
          id: users.id,
          role: users.role,
          passwordHash: users.passwordHash,
        })
        .from(users)
        .where(eq(users.id, 1))
        .limit(1);

      expect(admin?.role).toBe("admin");
      const adminPassword = process.env.ADMIN_PASSWORD ?? "AdminPassword123!";
      expect(
        await Bun.password.verify(adminPassword, admin?.passwordHash ?? ""),
      ).toBe(true);

      const explain = await explainBenchmarkProductList(pool, 1);
      expect(explain?.possible_keys).toContain(
        "idx_products_category_active_id",
      );
    } finally {
      await pool.end();
    }
  });
});
