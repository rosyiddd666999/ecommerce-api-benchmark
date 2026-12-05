import path from "node:path";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { createDb } from "./index";

const databaseUrl =
  process.env.DATABASE_URL ?? "mysql://app:app@127.0.0.1:3306/ecommerce";
const migrationsFolder = path.resolve(import.meta.dir, "../../drizzle");

const { db, pool } = createDb(databaseUrl, 1);

try {
  await migrate(db, { migrationsFolder });
  console.log("Database migrations applied.");
} finally {
  await pool.end();
}
