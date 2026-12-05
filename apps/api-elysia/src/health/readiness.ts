import { S3Client } from "bun";
import Redis from "ioredis";
import type { AppConfig } from "../config/env";
import { createPool } from "../db";

export type DependencyStatus = "ok" | "error";

export interface ReadinessChecks {
  mysql: DependencyStatus;
  redis: DependencyStatus;
  minio: DependencyStatus;
}

export interface ReadinessProbes {
  mysql: () => Promise<void>;
  redis: () => Promise<void>;
  minio: () => Promise<void>;
}

export interface ReadinessResult {
  healthy: boolean;
  checks: ReadinessChecks;
}

const DEFAULT_TIMEOUT_MS = 2000;

async function withTimeout(
  promise: Promise<unknown>,
  timeoutMs: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Readiness probe timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function runProbe(
  probe: () => Promise<void>,
  timeoutMs: number,
): Promise<DependencyStatus> {
  try {
    await withTimeout(probe(), timeoutMs);
    return "ok";
  } catch {
    return "error";
  }
}

/**
 * Run MySQL, Redis, and MinIO readiness checks concurrently with a timeout.
 */
export async function runReadinessChecks(
  probes: ReadinessProbes,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<ReadinessResult> {
  const [mysql, redis, minio] = await Promise.all([
    runProbe(probes.mysql, timeoutMs),
    runProbe(probes.redis, timeoutMs),
    runProbe(probes.minio, timeoutMs),
  ]);

  return {
    healthy: mysql === "ok" && redis === "ok" && minio === "ok",
    checks: { mysql, redis, minio },
  };
}

/**
 * Create live MySQL, Redis, and MinIO readiness probes from AppConfig.
 */
export function createReadinessResources(config: AppConfig): {
  probes: ReadinessProbes;
  close: () => Promise<void>;
} {
  const pool = createPool(config.database.url, 2);
  const redis = new Redis(config.redis.url, {
    password: config.redis.password || undefined,
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: DEFAULT_TIMEOUT_MS,
    retryStrategy: () => null,
  });
  // Suppress unhandled error events when Redis is unreachable during degraded checks.
  redis.on("error", () => {});

  const s3 = new S3Client({
    endpoint: config.s3.endpoint,
    region: config.s3.region,
    bucket: config.s3.bucket,
    accessKeyId: config.s3.accessKey,
    secretAccessKey: config.s3.secretKey,
  });

  const probes: ReadinessProbes = {
    mysql: async () => {
      await pool.query("SELECT 1");
    },
    redis: async () => {
      if (redis.status === "wait" || redis.status === "end") {
        await redis.connect();
      }
      const pong = await redis.ping();
      if (pong !== "PONG") {
        throw new Error("Unexpected Redis PING response");
      }
    },
    minio: async () => {
      await s3.list({ maxKeys: 1 });
    },
  };

  const close = async () => {
    await Promise.allSettled([
      pool.end(),
      redis.status === "wait" ? Promise.resolve() : redis.quit(),
    ]);
  };

  return { probes, close };
}
