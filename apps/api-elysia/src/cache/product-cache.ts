import type Redis from "ioredis";
import type {
  PaginationMeta,
  ProductListQuery,
  PublicProduct,
} from "../catalog/product-repository";
import type { AppLogger } from "../logging/logger";

export interface CacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  incr(key: string): Promise<number>;
}

/**
 * Redis-backed cache store with fail-open fallback to the database on transient Redis errors.
 */
export class RedisCacheStore implements CacheStore {
  constructor(
    private readonly redis: Redis,
    private readonly logger?: AppLogger,
  ) {}

  private async ensureConnected(): Promise<void> {
    if (this.redis.status === "wait") {
      await this.redis.connect();
    }
  }

  async get(key: string): Promise<string | null> {
    try {
      await this.ensureConnected();
      return await this.redis.get(key);
    } catch (error) {
      this.logger?.warn(
        { key, err_name: error instanceof Error ? error.name : "Error" },
        "Redis cache get failed",
      );
      return null;
    }
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    try {
      await this.ensureConnected();
      await this.redis.set(key, value, "EX", ttlSeconds);
    } catch (error) {
      this.logger?.warn(
        { key, err_name: error instanceof Error ? error.name : "Error" },
        "Redis cache set failed",
      );
    }
  }

  async del(key: string): Promise<void> {
    try {
      await this.ensureConnected();
      await this.redis.del(key);
    } catch (error) {
      this.logger?.warn(
        { key, err_name: error instanceof Error ? error.name : "Error" },
        "Redis cache del failed",
      );
    }
  }

  async incr(key: string): Promise<number> {
    try {
      await this.ensureConnected();
      return await this.redis.incr(key);
    } catch (error) {
      this.logger?.warn(
        { key, err_name: error instanceof Error ? error.name : "Error" },
        "Redis cache incr failed",
      );
      return 0;
    }
  }
}

interface MemoryCacheEntry {
  value: string;
  expiresAtMs: number;
}

/**
 * Deterministic in-memory TTL cache store for fast unit tests.
 */
export class MemoryCacheStore implements CacheStore {
  private readonly entries = new Map<string, MemoryCacheEntry>();
  private readonly counters = new Map<string, number>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  async get(key: string): Promise<string | null> {
    const entry = this.entries.get(key);
    if (!entry) {
      const counter = this.counters.get(key);
      return counter !== undefined ? String(counter) : null;
    }
    if (entry.expiresAtMs <= this.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.entries.set(key, {
      value,
      expiresAtMs: this.now() + ttlSeconds * 1000,
    });
  }

  async del(key: string): Promise<void> {
    this.entries.delete(key);
    this.counters.delete(key);
  }

  async incr(key: string): Promise<number> {
    const next = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, next);
    return next;
  }

  clear(): void {
    this.entries.clear();
    this.counters.clear();
  }
}

export interface CachedProductListPayload {
  data: PublicProduct[];
  meta: PaginationMeta;
}

export interface ProductCacheOptions {
  store: CacheStore;
  keyPrefix?: string;
  listTtlSeconds?: number;
  detailTtlSeconds?: number;
  onCacheEvent?: (event: "hit" | "miss", scope: "list" | "detail") => void;
}

export interface ProductCache {
  getList(query: ProductListQuery): Promise<CachedProductListPayload | null>;
  setList(
    query: ProductListQuery,
    payload: CachedProductListPayload,
  ): Promise<void>;
  getDetail(productId: number): Promise<PublicProduct | null>;
  setDetail(product: PublicProduct): Promise<void>;
  invalidateProduct(productId: number): Promise<void>;
  invalidateAllLists(): Promise<void>;
  invalidateAllCatalog(): Promise<void>;
}

const DEFAULT_LIST_TTL_SECONDS = 60;
const DEFAULT_DETAIL_TTL_SECONDS = 120;

export function buildCanonicalListSignature(query: ProductListQuery): string {
  const canonical = JSON.stringify({
    page: query.page,
    limit: query.limit,
    sort: query.sort,
    category_id: query.categoryId ?? null,
    min_price: query.minPrice ?? null,
    max_price: query.maxPrice ?? null,
    q: query.q?.trim() || null,
  });

  return new Bun.CryptoHasher("sha256")
    .update(canonical)
    .digest("hex")
    .slice(0, 24);
}

/**
 * Redis/in-memory cache-aside service for public active product lists and product details.
 */
export function createProductCache(options: ProductCacheOptions): ProductCache {
  const prefix = options.keyPrefix ?? "catalog";
  const listTtl = options.listTtlSeconds ?? DEFAULT_LIST_TTL_SECONDS;
  const detailTtl = options.detailTtlSeconds ?? DEFAULT_DETAIL_TTL_SECONDS;
  const listVersionKey = `${prefix}:products:list:v`;
  const catalogEpochKey = `${prefix}:catalog:v`;

  const getListVersion = async (): Promise<string> => {
    const raw = await options.store.get(listVersionKey);
    return raw ?? "0";
  };

  const getCatalogEpoch = async (): Promise<string> => {
    const raw = await options.store.get(catalogEpochKey);
    return raw ?? "0";
  };

  const detailKey = (epoch: string, id: number) =>
    `${prefix}:c${epoch}:products:detail:${id}`;

  return {
    async getList(query) {
      const [epoch, version] = await Promise.all([
        getCatalogEpoch(),
        getListVersion(),
      ]);
      const key = `${prefix}:c${epoch}:products:list:v${version}:${buildCanonicalListSignature(query)}`;
      const raw = await options.store.get(key);
      if (!raw) {
        options.onCacheEvent?.("miss", "list");
        return null;
      }

      try {
        const parsed = JSON.parse(raw) as CachedProductListPayload;
        options.onCacheEvent?.("hit", "list");
        return parsed;
      } catch {
        options.onCacheEvent?.("miss", "list");
        return null;
      }
    },

    async setList(query, payload) {
      const [epoch, version] = await Promise.all([
        getCatalogEpoch(),
        getListVersion(),
      ]);
      const key = `${prefix}:c${epoch}:products:list:v${version}:${buildCanonicalListSignature(query)}`;
      await options.store.set(key, JSON.stringify(payload), listTtl);
    },

    async getDetail(productId) {
      const epoch = await getCatalogEpoch();
      const raw = await options.store.get(detailKey(epoch, productId));
      if (!raw) {
        options.onCacheEvent?.("miss", "detail");
        return null;
      }

      try {
        const parsed = JSON.parse(raw) as PublicProduct;
        if (!parsed.active) {
          options.onCacheEvent?.("miss", "detail");
          return null;
        }
        options.onCacheEvent?.("hit", "detail");
        return parsed;
      } catch {
        options.onCacheEvent?.("miss", "detail");
        return null;
      }
    },

    async setDetail(product) {
      if (!product.active) {
        return;
      }
      const epoch = await getCatalogEpoch();
      await options.store.set(
        detailKey(epoch, product.id),
        JSON.stringify(product),
        detailTtl,
      );
    },

    async invalidateProduct(productId) {
      const epoch = await getCatalogEpoch();
      await Promise.all([
        options.store.del(detailKey(epoch, productId)),
        options.store.incr(listVersionKey),
      ]);
    },

    async invalidateAllLists() {
      await options.store.incr(listVersionKey);
    },

    async invalidateAllCatalog() {
      await Promise.all([
        options.store.incr(catalogEpochKey),
        options.store.incr(listVersionKey),
      ]);
    },
  };
}
