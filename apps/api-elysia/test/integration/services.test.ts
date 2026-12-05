import { describe, expect, it } from "bun:test";
import { S3Client } from "bun";
import Redis from "ioredis";
import { createDb } from "../../src/db";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: MySQL, Redis, and MinIO smoke checks", () => {
  it("executes round-trip operations against MySQL, Redis, and MinIO", async () => {
    const config = loadIntegrationConfig();
    const { pool } = createDb(config.database.url, 1);
    const redis = new Redis(config.redis.url, {
      password: config.redis.password || undefined,
      maxRetriesPerRequest: 1,
    });
    const s3 = new S3Client({
      endpoint: config.s3.endpoint,
      region: config.s3.region,
      bucket: config.s3.bucket,
      accessKeyId: config.s3.accessKey,
      secretAccessKey: config.s3.secretKey,
    });

    const redisKey = `test:smoke:${crypto.randomUUID()}`;
    const objectKey = `test-smoke/${crypto.randomUUID()}.txt`;

    try {
      const [rows] = await pool.query("SELECT DATABASE() AS db_name");
      const dbName = (rows as Array<{ db_name: string }>)[0]?.db_name ?? "";
      expect(dbName).toMatch(/^(app_test|ecommerce_test|.*_test)$/);

      await redis.set(redisKey, "ok", "EX", 30);
      expect(await redis.get(redisKey)).toBe("ok");
      await redis.del(redisKey);

      await s3.write(objectKey, "minio-smoke-ok", { type: "text/plain" });
      expect(await s3.exists(objectKey)).toBe(true);
      await s3.delete(objectKey);
      expect(await s3.exists(objectKey)).toBe(false);
    } finally {
      await Promise.allSettled([pool.end(), redis.quit()]);
    }
  });
});
