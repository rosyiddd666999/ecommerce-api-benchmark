import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";
import { createJwtService } from "../../src/auth/jwt";
import {
  createAuthTokenService,
  MemoryRefreshTokenStore,
} from "../../src/auth/token-service";
import {
  buildCanonicalListSignature,
  createProductCache,
  MemoryCacheStore,
  RedisCacheStore,
} from "../../src/cache/product-cache";
import { MemoryCategoryRepository } from "../../src/catalog/category-repository";
import {
  MemoryProductRepository,
  type ProductRepository,
} from "../../src/catalog/product-repository";
import { createRedisClient } from "../../src/redis/client";
import { MemoryUserRepository } from "../../src/users/repository";
import { createTestClient } from "../helpers/api-client";

describe("Product cache-aside (unit)", () => {
  it("populates list and detail caches on miss and serves second request without hitting repository", async () => {
    const categories = new MemoryCategoryRepository();
    const cat = await categories.create({ name: "Wearables" });
    const baseRepo = new MemoryProductRepository(categories);
    const created = await baseRepo.create({
      title: "Smart Watch X",
      description: "Water resistant smartwatch with AMOLED display.",
      price: 2_000_000,
      quantity: 20,
      categoryId: cat.id,
    });
    const inactive = await baseRepo.create({
      title: "Hidden Watch Draft",
      description: "Draft product not visible to public catalog reads.",
      price: 1_500_000,
      quantity: 5,
      categoryId: cat.id,
      active: false,
    });

    let listCalls = 0;
    let detailCalls = 0;
    const spiedRepo: ProductRepository = {
      list: async (q) => {
        listCalls += 1;
        return baseRepo.list(q);
      },
      findById: async (id, opts) => {
        detailCalls += 1;
        return baseRepo.findById(id, opts);
      },
      create: (input) => baseRepo.create(input),
      update: (id, input) => baseRepo.update(id, input),
      softDelete: (id) => baseRepo.softDelete(id),
      attachImage: (id, key, kind) => baseRepo.attachImage(id, key, kind),
      detachImage: (id, key) => baseRepo.detachImage(id, key),
    };

    const events: string[] = [];
    const cacheStore = new MemoryCacheStore();
    const productCache = createProductCache({
      store: cacheStore,
      onCacheEvent: (event, scope) => events.push(`${scope}:${event}`),
    });

    const jwt = createJwtService({
      accessSecret: "unit-cache-access-secret-value-1234",
      accessTtl: "15m",
    });
    const users = new MemoryUserRepository();
    const tokenService = createAuthTokenService({
      jwt,
      store: new MemoryRefreshTokenStore(),
      refreshTtl: "7d",
    });

    const app = createApp({
      auth: {
        users,
        jwt,
        tokenService,
        cookie: {
          secure: false,
          maxAgeSeconds: tokenService.refreshTtlSeconds,
        },
      },
      catalog: {
        categories,
        products: spiedRepo,
        productCache,
        publicAssetBaseUrl: "http://localhost:9000/ecommerce",
      },
    });
    const api = createTestClient(app);

    // 1. First list call -> miss (DB called once); second identical call -> hit (DB not called)
    const list1 = await api.api.v1.products.get({
      query: { category_id: cat.id },
    });
    const list2 = await api.api.v1.products.get({
      query: { category_id: cat.id },
    });
    expect(list1.status).toBe(200);
    expect(list2.status).toBe(200);
    expect(list1.data).toEqual(list2.data);
    expect(listCalls).toBe(1);

    // 2. First detail call -> miss; second identical call -> hit
    const det1 = await api.api.v1.products({ id: created.id }).get();
    const det2 = await api.api.v1.products({ id: created.id }).get();
    expect(det1.status).toBe(200);
    expect(det2.status).toBe(200);
    expect(det1.data).toEqual(det2.data);
    expect(detailCalls).toBe(1);

    // 3. Inactive product never hits or populates public cache
    const inactiveRes = await api.api.v1.products({ id: inactive.id }).get();
    expect(inactiveRes.status).toBe(404);
    expect(await productCache.getDetail(inactive.id)).toBeNull();

    expect(events).toContain("list:miss");
    expect(events).toContain("list:hit");
    expect(events).toContain("detail:miss");
    expect(events).toContain("detail:hit");
  });

  it("produces canonical signatures independent of undefined filters", () => {
    const a = buildCanonicalListSignature({
      page: 1,
      limit: 20,
      sort: "-created_at",
      q: "  ",
    });
    const b = buildCanonicalListSignature({
      page: 1,
      limit: 20,
      sort: "-created_at",
    });
    expect(a).toBe(b);
  });

  it("fails open cleanly when Redis cache is unreachable", async () => {
    const deadRedis = createRedisClient({ url: "redis://127.0.0.1:1" });
    deadRedis.on("error", () => {});
    const store = new RedisCacheStore(deadRedis);
    expect(await store.get("k1")).toBeNull();
    await store.set("k1", "val", 60);
    expect(await store.incr("v1")).toBe(0);
    await store.del("k1");
    await deadRedis.quit().catch(() => {});
  });
});
