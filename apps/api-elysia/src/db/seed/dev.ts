import { createDb } from "../index";
import { DEV_SEED_PROFILE } from "./data";
import { explainBenchmarkProductList, seedDatabase } from "./runner";

const databaseUrl =
  process.env.DATABASE_URL ?? "mysql://app:app@127.0.0.1:3306/ecommerce";

const startedAt = performance.now();
const { db, pool } = createDb(databaseUrl, 4);

try {
  const counts = await seedDatabase(db, pool, DEV_SEED_PROFILE);
  const explain = await explainBenchmarkProductList(pool, 1);
  const elapsedSeconds = ((performance.now() - startedAt) / 1000).toFixed(2);

  console.log(
    `Development seed complete in ${elapsedSeconds}s:`,
    JSON.stringify(counts),
  );
  console.log(
    "Benchmark query EXPLAIN:",
    JSON.stringify({
      type: explain?.type ?? null,
      possible_keys: explain?.possible_keys ?? null,
      key: explain?.key ?? null,
      extra: explain?.Extra ?? null,
    }),
  );
} finally {
  await pool.end();
}
