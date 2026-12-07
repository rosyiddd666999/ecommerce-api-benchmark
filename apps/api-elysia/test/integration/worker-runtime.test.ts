import { describe, expect, it } from "bun:test";
import { createWorkerRuntime } from "../../src/async/worker-runtime";
import { createDb } from "../../src/db";
import { createLogger } from "../../src/logging/logger";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: WorkerRuntime against MySQL and Redis", () => {
  it("processes jobs across email and maintenance workers and exits cleanly", async () => {
    const config = loadIntegrationConfig({
      QUEUE_PREFIX: `wk-${crypto.randomUUID().slice(0, 8)}`,
    });
    const { db, pool } = createDb(config.database.url, 2);
    const logger = createLogger({ enabled: false });

    const handledEmailIds: number[] = [];
    const handledMaintenanceNames: string[] = [];

    let emailDoneResolve: (() => void) | undefined;
    const emailDone = new Promise<void>((resolve) => {
      emailDoneResolve = resolve;
    });
    let maintDoneResolve: (() => void) | undefined;
    const maintDone = new Promise<void>((resolve) => {
      maintDoneResolve = resolve;
    });

    const runtime = createWorkerRuntime({
      config,
      logger,
      db,
      pool,
      pollOutboxBatch: false,
      registerSchedulers: false,
      onEmailJob: async (job) => {
        handledEmailIds.push(job.data.outboxId);
        emailDoneResolve?.();
      },
      onMaintenanceJob: async (job) => {
        handledMaintenanceNames.push(job.name);
        maintDoneResolve?.();
      },
    });

    try {
      await runtime.start();

      await runtime.queues.emailQueue.add("email.order_created", {
        outboxId: 101,
        topic: "email.order_created",
        payload: { order_id: 1 },
      });
      await runtime.queues.maintenanceQueue.add("expire-pending-orders", {
        triggeredAt: new Date().toISOString(),
      });

      await Promise.all([emailDone, maintDone]);

      expect(handledEmailIds).toEqual([101]);
      expect(handledMaintenanceNames).toEqual(["expire-pending-orders"]);
    } finally {
      await runtime.queues.emailQueue
        .obliterate({ force: true })
        .catch(() => {});
      await runtime.queues.maintenanceQueue
        .obliterate({ force: true })
        .catch(() => {});
      await runtime.stop();
      await pool.end();
    }
  });
});
