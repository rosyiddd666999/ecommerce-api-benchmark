import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";
import {
  createProductCache,
  MemoryCacheStore,
} from "../../src/cache/product-cache";
import { MemoryCategoryRepository } from "../../src/catalog/category-repository";
import { MemoryProductRepository } from "../../src/catalog/product-repository";
import { MemoryCartRepository } from "../../src/commerce/cart-repository";
import {
  createMetricsRegistry,
  DOCUMENTED_METRIC_NAMES,
  normalizeHttpRouteLabel,
} from "../../src/metrics/registry";

describe("Prometheus MetricsRegistry and /metrics plugin (unit)", () => {
  it("normalizes unknown 404 paths to prevent cardinality explosion", () => {
    expect(normalizeHttpRouteLabel("/api/v1/products/:id", 200)).toBe(
      "/api/v1/products/:id",
    );
    expect(normalizeHttpRouteLabel("", 404)).toBe("unmatched");
    expect(normalizeHttpRouteLabel("/*", 404)).toBe("unmatched");
    expect(normalizeHttpRouteLabel(undefined, 500)).toBe("unknown");
  });

  it("returns 404 on GET /metrics when disabled and serves Prometheus format when enabled", async () => {
    const disabledApp = createApp({ metricsEnabled: false });
    const disabledRes = await disabledApp.handle(
      new Request("http://localhost/metrics"),
    );
    expect(disabledRes.status).toBe(404);

    const categories = new MemoryCategoryRepository();
    const cat = await categories.create({ name: "Audio" });
    const products = new MemoryProductRepository(categories);
    const createdProduct = await products.create({
      categoryId: cat.id,
      title: "DAC Amp",
      description: "Desktop headphone DAC amplifier",
      price: 1_500_000,
      quantity: 5,
      colors: ["black"],
      active: true,
    });

    const metrics = createMetricsRegistry({
      collectDefaultMetrics: true,
      collectors: {
        inspectDbPool: () => ({ total: 5, active: 1, idle: 4, queued: 0 }),
        inspectDependencies: async () => ({ mysql: true, redis: true }),
        inspectQueues: async () => [
          {
            queue: "email",
            waiting: 2,
            active: 1,
            delayed: 0,
            failed: 0,
            completed: 10,
          },
        ],
      },
    });

    const productCache = createProductCache({
      store: new MemoryCacheStore(),
      onCacheEvent: (event, scope) => metrics.recordCacheEvent(event, scope),
    });

    const enabledApp = createApp({
      metrics,
      metricsEnabled: true,
      catalog: {
        categories,
        products,
        productCache,
        publicAssetBaseUrl: "http://localhost:9000/ecommerce",
      },
      commerce: {
        carts: new MemoryCartRepository(products),
      },
    });

    // Trigger normalized detail route twice (miss -> hit)
    const first = await enabledApp.handle(
      new Request(`http://localhost/api/v1/products/${createdProduct.id}`),
    );
    expect(first.status).toBe(200);
    const second = await enabledApp.handle(
      new Request(`http://localhost/api/v1/products/${createdProduct.id}`),
    );
    expect(second.status).toBe(200);

    // Hit unmatched 404 routes to ensure route normalization avoids distinct labels
    await enabledApp.handle(new Request("http://localhost/nonexistent-a"));
    await enabledApp.handle(new Request("http://localhost/nonexistent-b"));

    const metricsRes = await enabledApp.handle(
      new Request("http://localhost/metrics"),
    );
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.headers.get("content-type")).toContain("text/plain");

    const text = await metricsRes.text();
    for (const metricName of DOCUMENTED_METRIC_NAMES) {
      expect(text).toContain(metricName);
    }

    expect(text).toContain(
      'http_requests_total{method="GET",route="/api/v1/products/:id",status="200"} 2',
    );
    expect(text).toContain(
      'http_requests_total{method="GET",route="unmatched",status="404"} 2',
    );
    expect(text).toContain('cache_misses_total{scope="detail"} 1');
    expect(text).toContain('cache_hits_total{scope="detail"} 1');
    expect(text).toContain('db_pool_connections{state="idle"} 4');
    expect(text).toContain('dependency_up{dependency="mysql"} 1');
    expect(text).toContain('queue_jobs_count{queue="email",state="waiting"} 2');
    expect(text).toContain("process_resident_memory_bytes");
  });
});
