import { createDb } from "../index";
import { TEST_SEED_PROFILE } from "./data";
import { seedDatabase } from "./runner";

const databaseUrl =
  process.env.DATABASE_URL ?? "mysql://root:root@127.0.0.1:3306/app_test";

const startedAt = performance.now();
const { db, pool } = createDb(databaseUrl, 2);

try {
  const counts = await seedDatabase(db, pool, TEST_SEED_PROFILE);
  const elapsedSeconds = ((performance.now() - startedAt) / 1000).toFixed(2);
  console.log(
    `Test seed complete in ${elapsedSeconds}s:`,
    JSON.stringify(counts),
  );
} finally {
  await pool.end();
}
