import { describe, expect, it } from "bun:test";
import type { Job } from "bullmq";
import {
  calculatePendingOrderCutoff,
  createMaintenanceJobProcessor,
  EXPIRE_PENDING_ORDERS_CRON,
  EXPIRE_PENDING_ORDERS_SCHEDULER_ID,
  PRUNE_AND_EXPIRE_CRON,
  PRUNE_AND_EXPIRE_SCHEDULER_ID,
  registerMaintenanceSchedulers,
} from "../../src/async/maintenance-jobs";
import type {
  MaintenanceJobData,
  MaintenanceJobName,
} from "../../src/async/queues";
import type { Database } from "../../src/db";
import { createLogger } from "../../src/logging/logger";

describe("Maintenance expire-pending-orders job (unit)", () => {
  it("computes the 24-hour cutoff accurately", () => {
    const now = new Date("2026-12-07T12:00:00.000Z");
    const cutoff = calculatePendingOrderCutoff({ olderThanHours: 24, now });
    expect(cutoff.toISOString()).toBe("2026-12-06T12:00:00.000Z");
  });

  it("registers the expire-pending-orders job scheduler idempotently", async () => {
    const calls: Array<{
      id: string;
      pattern?: string;
      templateName?: string;
    }> = [];

    await registerMaintenanceSchedulers({
      upsertJobScheduler: async (id, repeatOpts, jobTemplate) => {
        calls.push({
          id,
          pattern: repeatOpts.pattern,
          templateName: jobTemplate?.name,
        });
        return {} as never;
      },
    });

    expect(calls).toEqual([
      {
        id: EXPIRE_PENDING_ORDERS_SCHEDULER_ID,
        pattern: EXPIRE_PENDING_ORDERS_CRON,
        templateName: "expire-pending-orders",
      },
      {
        id: PRUNE_AND_EXPIRE_SCHEDULER_ID,
        pattern: PRUNE_AND_EXPIRE_CRON,
        templateName: "prune-and-expire",
      },
    ]);
  });

  it("dispatches expire-pending-orders jobs and delegates cleanly", async () => {
    let calls = 0;
    const processor = createMaintenanceJobProcessor({
      db: {} as Database,
      logger: createLogger({ enabled: false }),
      expireOptions: { olderThanHours: 24, batchSize: 50 },
      runExpirePendingOrders: async (_db, opts) => {
        calls++;
        expect(opts?.olderThanHours).toBe(24);
        return {
          expiredCount: 2,
          expiredOrderIds: [11, 12],
          restoredProductIds: [5],
        };
      },
    });

    const res = await processor({
      id: "maint-1",
      name: "expire-pending-orders",
      data: { triggeredAt: "2026-12-07T00:00:00.000Z" },
    } as unknown as Job<MaintenanceJobData, unknown, MaintenanceJobName>);

    expect(calls).toBe(1);
    expect(res).toEqual({
      expiredCount: 2,
      expiredOrderIds: [11, 12],
      restoredProductIds: [5],
    });
  });
});
