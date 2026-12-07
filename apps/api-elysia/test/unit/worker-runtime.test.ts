import { describe, expect, it } from "bun:test";
import { createWorkerRuntime } from "../../src/async/worker-runtime";
import { loadConfig } from "../../src/config/env";
import type { Database } from "../../src/db";
import { createLogger } from "../../src/logging/logger";

function createUnitConfig() {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    APP_URL: "http://localhost:3000",
    API_URL: "http://localhost:3000",
    ALLOWED_ORIGINS: "http://localhost:3001",
    DATABASE_URL: "mysql://app:app@127.0.0.1:3306/ecommerce_test",
    REDIS_URL: "redis://127.0.0.1:6399",
    S3_ENDPOINT: "http://127.0.0.1:9000",
    S3_BUCKET: "ecommerce",
    S3_ACCESS_KEY: "minioadmin",
    S3_SECRET_KEY: "minioadmin",
    JWT_ACCESS_SECRET: "unit-worker-access-secret-value-1234",
    JWT_REFRESH_SECRET: "unit-worker-refresh-secret-value-1234",
    QUEUE_PREFIX: "worker-unit",
  });
}

describe("WorkerRuntime lifecycle (unit)", () => {
  it("runs scheduler registration, prevents overlapping polls, and stops idempotently", async () => {
    const config = createUnitConfig();
    const logger = createLogger({ enabled: false });

    let schedulersRegistered = 0;
    let pollCalls = 0;
    let activePolls = 0;
    let maxConcurrentPolls = 0;
    let cleanedUp = false;

    const runtime = createWorkerRuntime({
      config,
      logger,
      db: {} as Database,
      autorun: false,
      outboxPollIntervalMs: 15,
      registerSchedulers: async () => {
        schedulersRegistered++;
      },
      pollOutboxBatch: async () => {
        pollCalls++;
        activePolls++;
        maxConcurrentPolls = Math.max(maxConcurrentPolls, activePolls);
        await new Promise((r) => setTimeout(r, 25));
        activePolls--;
        return 0;
      },
      onBeforeClose: async () => {
        cleanedUp = true;
      },
    });

    await runtime.start();
    // Second start is a no-op
    await runtime.start();
    await new Promise((r) => setTimeout(r, 60));

    await Promise.all([runtime.stop(), runtime.stop()]);

    expect(schedulersRegistered).toBe(1);
    expect(pollCalls).toBeGreaterThanOrEqual(2);
    expect(maxConcurrentPolls).toBe(1);
    expect(activePolls).toBe(0);
    expect(cleanedUp).toBe(true);
  });
});
