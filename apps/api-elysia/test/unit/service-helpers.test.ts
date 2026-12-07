import { describe, expect, it } from "bun:test";
import type Redis from "ioredis";
import { createApp } from "../../src/app";
import { buildOutboxJobId, quitRedisQuietly } from "../../src/async/queues";
import { restoreOrderStockTx } from "../../src/commerce/order-stock";
import {
  isDuplicateKeyError,
  isForeignKeyMissingParentError,
  isForeignKeyReferencedError,
} from "../../src/db/errors";
import { runReadinessChecks } from "../../src/health/readiness";
import {
  buildProductImageObjectKey,
  MemoryMediaStorage,
} from "../../src/media/storage";
import {
  applyRateLimitHeaders,
  MemoryRateLimitStore,
  RedisRateLimitStore,
} from "../../src/rate-limit/limiter";

describe("Core service helpers (unit)", () => {
  it("classifies MySQL duplicate and foreign-key error variants safely", () => {
    expect(isDuplicateKeyError({ code: "ER_DUP_ENTRY" })).toBe(true);
    expect(isDuplicateKeyError({ cause: { errno: 1062 } })).toBe(true);
    expect(isDuplicateKeyError(null)).toBe(false);
    expect(isDuplicateKeyError("ER_DUP_ENTRY")).toBe(false);

    expect(isForeignKeyReferencedError({ code: "ER_ROW_IS_REFERENCED" })).toBe(
      true,
    );
    expect(
      isForeignKeyReferencedError({
        cause: { code: "ER_ROW_IS_REFERENCED_2" },
      }),
    ).toBe(true);
    expect(isForeignKeyReferencedError({ errno: 1451 })).toBe(true);
    expect(isForeignKeyReferencedError({ errno: 9999 })).toBe(false);

    expect(
      isForeignKeyMissingParentError({ code: "ER_NO_REFERENCED_ROW_2" }),
    ).toBe(true);
    expect(isForeignKeyMissingParentError({ cause: { errno: 1452 } })).toBe(
      true,
    );
    expect(isForeignKeyMissingParentError({})).toBe(false);
  });

  it("aggregates quantities and locks product IDs in ascending order inside restoreOrderStockTx", async () => {
    let selectCall = 0;
    const lockedOrderCalls: unknown[] = [];
    const updatedWhereCalls: number[] = [];

    const mockTx = {
      select: () => ({
        from: () => {
          selectCall++;
          if (selectCall === 1) {
            return {
              where: async () => [
                { productId: 9, quantity: 2 },
                { productId: null, quantity: 4 },
                { productId: 3, quantity: 1 },
                { productId: 9, quantity: 3 },
              ],
            };
          }
          return {
            where: () => ({
              orderBy: (col: unknown) => {
                lockedOrderCalls.push(col);
                return {
                  for: async () => [{ id: 3 }, { id: 9 }],
                };
              },
            }),
          };
        },
      }),
      update: () => ({
        set: () => ({
          where: async () => {
            updatedWhereCalls.push(updatedWhereCalls.length + 1);
          },
        }),
      }),
    } as unknown as Parameters<typeof restoreOrderStockTx>[0];

    const restored = await restoreOrderStockTx(mockTx, 42);
    expect(restored).toEqual([3, 9]);
    expect(lockedOrderCalls).toHaveLength(1);
    expect(updatedWhereCalls).toHaveLength(2);

    const emptyTx = {
      select: () => ({
        from: () => ({
          where: async () => [{ productId: null, quantity: 1 }],
        }),
      }),
      update: () => {
        throw new Error("Should not update when no product IDs exist");
      },
    } as unknown as Parameters<typeof restoreOrderStockTx>[0];
    expect(await restoreOrderStockTx(emptyTx, 43)).toEqual([]);
  });

  it("handles rate-limiter stores, Redis Lua fallback, and disabled middleware cleanly", async () => {
    let currentMs = 1_000_000;
    const memStore = new MemoryRateLimitStore(() => currentMs);
    const first = await memStore.consume("ip:127.0.0.1", 2, 10);
    const second = await memStore.consume("ip:127.0.0.1", 2, 10);
    const third = await memStore.consume("ip:127.0.0.1", 2, 10);
    expect(first.allowed).toBe(true);
    expect(second.remaining).toBe(0);
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSeconds).toBe(10);

    const headers: Record<string, string | number | undefined> = {};
    applyRateLimitHeaders(headers, third);
    expect(headers["x-ratelimit-limit"]).toBe("2");
    expect(headers["retry-after"]).toBe("10");

    // Advance clock past window expiry -> bucket resets cleanly
    currentMs += 11_000;
    const resetDecision = await memStore.consume("ip:127.0.0.1", 2, 10);
    expect(resetDecision.allowed).toBe(true);
    expect(resetDecision.remaining).toBe(1);
    memStore.clear();

    let connected = false;
    const redisStore = new RedisRateLimitStore({
      status: "wait",
      connect: async () => {
        connected = true;
      },
      eval: async () => [3, 45],
    } as unknown as Redis);
    const redisDecision = await redisStore.consume("rl:k", 2, 60);
    expect(connected).toBe(true);
    expect(redisDecision.allowed).toBe(false);
    expect(redisDecision.retryAfterSeconds).toBe(45);

    const app = createApp();
    const res = await app.handle(new Request("http://localhost/health"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-ratelimit-limit")).toBeNull();
  });

  it("validates outbox job IDs and quitRedisQuietly disconnect fallback", async () => {
    expect(() => buildOutboxJobId(0)).toThrow();
    expect(() => buildOutboxJobId(-5)).toThrow();
    expect(() => buildOutboxJobId(1.5)).toThrow();
    expect(buildOutboxJobId(99)).toBe("outbox-99");

    await quitRedisQuietly({ status: "end" } as unknown as Redis);

    let disconnected = false;
    await quitRedisQuietly({
      status: "ready",
      quit: async () => {
        throw new Error("Socket closed");
      },
      disconnect: () => {
        disconnected = true;
      },
    } as unknown as Redis);
    expect(disconnected).toBe(true);
  });

  it("normalizes media keys and handles MemoryMediaStorage + readiness partial failure", async () => {
    const jpgKey = buildProductImageObjectKey(12, "image/jpeg", "photo.JPEG ");
    expect(jpgKey).toMatch(/^products\/12\/.+\.jpeg$/);

    const fallbackKey = buildProductImageObjectKey(
      12,
      "image/webp",
      "malicious.exe",
    );
    expect(fallbackKey).toMatch(/^products\/12\/.+\.webp$/);
    expect(() =>
      buildProductImageObjectKey(12, "image/png", "../evil.png"),
    ).toThrow();

    const storage = new MemoryMediaStorage("https://cdn.example.test/");
    const putUrl = await storage.presignPutObject({
      objectKey: fallbackKey,
      contentType: "image/webp",
    });
    expect(putUrl).toContain(`https://cdn.example.test/${fallbackKey}`);
    expect(await storage.statObject(fallbackKey)).toBeNull();
    storage.putMockObject(fallbackKey, { size: 123, type: "image/webp" });
    expect(await storage.statObject(fallbackKey)).toEqual({
      size: 123,
      type: "image/webp",
    });
    await storage.deleteObject(fallbackKey);
    expect(await storage.statObject(fallbackKey)).toBeNull();

    const readiness = await runReadinessChecks(
      {
        mysql: async () => {},
        redis: () => new Promise(() => {}),
        minio: async () => {
          throw new Error("MinIO down");
        },
      },
      25,
    );
    expect(readiness).toEqual({
      healthy: false,
      checks: {
        mysql: "ok",
        redis: "error",
        minio: "error",
      },
    });
  });
});
