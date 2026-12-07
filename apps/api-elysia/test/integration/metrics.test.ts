import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";
import { createQueues } from "../../src/async/queues";
import {
  createProductCache,
  RedisCacheStore,
} from "../../src/cache/product-cache";
import { MySqlCategoryRepository } from "../../src/catalog/category-repository";
import { MySqlProductRepository } from "../../src/catalog/product-repository";
import { MySqlCartRepository } from "../../src/commerce/cart-repository";
import { createDb } from "../../src/db";
import {
  createReadinessResources,
  runReadinessChecks,
} from "../../src/health/readiness";
import { createLogger } from "../../src/logging/logger";
import {
  createMetricsRegistry,
  readMySqlPoolStats,
} from "../../src/metrics/registry";
import { createRedisClient } from "../../src/redis/client";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Prometheus /metrics against live MySQL, Redis, cache, and BullMQ", () => {
  it("reports real dependency readiness, DB pool stats, cache counters, and BullMQ queue depth", async () => {
    const config = loadIntegrationConfig({
      QUEUE_PREFIX: `met-${crypto.randomUUID().slice(0, 8)}`,
    });
    const { db, pool } = createDb(config.database.url, 4);
    const redis = createRedisClient({
      url: config.redis.url,
      password: config.redis.password,
    });
    const { probes, close } = createReadinessResources(config);
    const queues = createQueues({
      redisUrl: config.redis.url,
      redisPassword: config.redis.password,
      prefix: config.queue.prefix,
    });

    const metrics = createMetricsRegistry({
      collectors: {
        inspectDbPool: () => readMySqlPoolStats(pool),
        inspectDependencies: async () => {
          const result = await runReadinessChecks(probes, 1_500);
          return {
            mysql: result.checks.mysql === "ok",
            redis: result.checks.redis === "ok",
          };
        },
        inspectQueues: () => queues.getQueueDepths(),
      },
    });

    const productCache = createProductCache({
      keyPrefix: `met-cache-${crypto.randomUUID().slice(0, 8)}`,
      store: new RedisCacheStore(redis, createLogger({ enabled: false })),
      onCacheEvent: (event, scope) => metrics.recordCacheEvent(event, scope),
    });

    const app = createApp({
      metrics,
      metricsEnabled: true,
      readinessProbes: probes,
      catalog: {
        categories: new MySqlCategoryRepository(db),
        products: new MySqlProductRepository(db),
        productCache,
        publicAssetBaseUrl: config.s3.publicUrl,
      },
      commerce: {
        carts: new MySqlCartRepository(db),
      },
    });

    try {
      await queues.emailQueue.add("email.order_created", {
        outboxId: 77,
        topic: "email.order_created",
        payload: { order_id: 77 },
      });

      // Trigger product list twice to exercise Redis cache miss -> hit
      const firstList = await app.handle(
        new Request("http://localhost/api/v1/products?page=1&limit=5"),
      );
      expect(firstList.status).toBe(200);
      const secondList = await app.handle(
        new Request("http://localhost/api/v1/products?page=1&limit=5"),
      );
      expect(secondList.status).toBe(200);

      const metricsRes = await app.handle(
        new Request("http://localhost/metrics"),
      );
      expect(metricsRes.status).toBe(200);
      const body = await metricsRes.text();

      expect(body).toContain('dependency_up{dependency="mysql"} 1');
      expect(body).toContain('dependency_up{dependency="redis"} 1');
      expect(body).toContain(
        'queue_jobs_count{queue="email",state="waiting"} 1',
      );
      expect(body).toContain('cache_misses_total{scope="list"} 1');
      expect(body).toContain('cache_hits_total{scope="list"} 1');
      expect(body).toContain(
        'http_requests_total{method="GET",route="/api/v1/products",status="200"} 2',
      );
    } finally {
      await queues.emailQueue.obliterate({ force: true }).catch(() => {});
      await queues.maintenanceQueue.obliterate({ force: true }).catch(() => {});
      await queues.close();
      await close();
      await redis.quit().catch(() => {});
      await pool.end();
    }
  });
});
