import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import * as schema from "./schema";

export function createPool(databaseUrl: string, connectionLimit = 10) {
  return mysql.createPool({
    uri: databaseUrl,
    connectionLimit,
    timezone: "Z",
    charset: "utf8mb4",
    enableKeepAlive: true,
    allowPublicKeyRetrieval: true,
  });
}

export function createDb(databaseUrl: string, connectionLimit = 10) {
  const pool = createPool(databaseUrl, connectionLimit);
  const db = drizzle(pool, { schema, mode: "default" });
  return { db, pool };
}

export type Database = ReturnType<typeof createDb>["db"];
export { schema };
