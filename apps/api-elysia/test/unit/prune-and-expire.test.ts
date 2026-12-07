import { describe, expect, it } from "bun:test";
import type { Job } from "bullmq";
import {
  calculateRetentionCutoff,
  createMaintenanceJobProcessor,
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

describe("Maintenance prune-and-expire job (unit)", () => {
  it("computes 30-day and 7-day retention cutoffs accurately", () => {
    const now = new Date("2026-12-31T00:00:00.000Z");
    expect(calculateRetentionCutoff(30, now).toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
    expect(calculateRetentionCutoff(7, now).toISOString()).toBe(
      "2026-12-24T00:00:00.000Z",
    );
  });

  it("registers prune-and-expire scheduler and dispatches jobs cleanly", async () => {
    const registered: string[] = [];
    await registerMaintenanceSchedulers({
      upsertJobScheduler: async (id) => {
        registered.push(id);
        return {} as never;
      },
    });
    expect(registered).toContain(PRUNE_AND_EXPIRE_SCHEDULER_ID);
    expect(PRUNE_AND_EXPIRE_CRON).toBe("0 * * * *");

    let pruneCalled = 0;
    const processor = createMaintenanceJobProcessor({
      db: {} as Database,
      logger: createLogger({ enabled: false }),
      pruneOptions: {
        processedEventsRetentionDays: 30,
        sentOutboxRetentionDays: 7,
      },
      runPruneAndExpire: async (_db, opts) => {
        pruneCalled++;
        expect(opts?.processedEventsRetentionDays).toBe(30);
        expect(opts?.sentOutboxRetentionDays).toBe(7);
        return {
          deactivatedCoupons: 3,
          deletedProcessedEvents: 10,
          deletedSentOutbox: 5,
        };
      },
    });

    const result = await processor({
      id: "maint-2",
      name: "prune-and-expire",
      data: { triggeredAt: "2026-12-31T00:00:00.000Z" },
    } as unknown as Job<MaintenanceJobData, unknown, MaintenanceJobName>);

    expect(pruneCalled).toBe(1);
    expect(result).toEqual({
      deactivatedCoupons: 3,
      deletedProcessedEvents: 10,
      deletedSentOutbox: 5,
    });
  });
});
