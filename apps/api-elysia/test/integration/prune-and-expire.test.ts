import { describe, expect, it } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import {
  PRUNE_AND_EXPIRE_SCHEDULER_ID,
  pruneAndExpireRecords,
} from "../../src/async/maintenance-jobs";
import { createWorkerRuntime } from "../../src/async/worker-runtime";
import { createDb } from "../../src/db";
import { outbox, processedEvents } from "../../src/db/schema/async";
import { coupons } from "../../src/db/schema/commerce";
import { createLogger } from "../../src/logging/logger";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Prune aged async records and deactivate expired coupons", () => {
  it("deactivates expired coupons and prunes 30d+ processed_events and 7d+ sent outbox while keeping pending/failed and recent rows", async () => {
    const config = loadIntegrationConfig({
      QUEUE_PREFIX: `prn-${crypto.randomUUID().slice(0, 8)}`,
    });
    const { db, pool } = createDb(config.database.url, 4);
    const logger = createLogger({ enabled: false });
    const suffix = crypto.randomUUID().slice(0, 8);
    const nowMs = Date.now();

    const [expiredCouponRes] = await db.insert(coupons).values({
      code: `EXP-${suffix}`,
      type: "fixed",
      value: 10_000,
      startsAt: new Date(nowMs - 48 * 3_600_000),
      expiresAt: new Date(nowMs - 3_600_000),
      active: true,
    });
    const [activeCouponRes] = await db.insert(coupons).values({
      code: `ACT-${suffix}`,
      type: "percent",
      value: 10,
      startsAt: new Date(nowMs - 3_600_000),
      expiresAt: new Date(nowMs + 24 * 3_600_000),
      active: true,
    });
    const couponIds = [expiredCouponRes.insertId, activeCouponRes.insertId];

    const [oldEventRes] = await db.insert(processedEvents).values({
      eventId: `evt_old_${suffix}`,
      type: "checkout.session.completed",
      processedAt: new Date(nowMs - 31 * 86_400_000),
    });
    const [recentEventRes] = await db.insert(processedEvents).values({
      eventId: `evt_recent_${suffix}`,
      type: "checkout.session.completed",
      processedAt: new Date(nowMs - 29 * 86_400_000),
    });
    const eventIds = [oldEventRes.insertId, recentEventRes.insertId];

    const [oldSentOutboxRes] = await db.insert(outbox).values({
      topic: "email.order_created",
      payload: { order_id: 1 },
      status: "sent",
      attempts: 1,
      processedAt: new Date(nowMs - 8 * 86_400_000),
    });
    const [recentSentOutboxRes] = await db.insert(outbox).values({
      topic: "email.order_created",
      payload: { order_id: 2 },
      status: "sent",
      attempts: 1,
      processedAt: new Date(nowMs - 6 * 86_400_000),
    });
    const [oldPendingOutboxRes] = await db.insert(outbox).values({
      topic: "email.order_created",
      payload: { order_id: 3 },
      status: "pending",
      attempts: 0,
      createdAt: new Date(nowMs - 20 * 86_400_000),
    });
    const [oldFailedOutboxRes] = await db.insert(outbox).values({
      topic: "email.payment_failed",
      payload: { order_id: 4 },
      status: "failed",
      attempts: 5,
      processedAt: new Date(nowMs - 20 * 86_400_000),
    });
    const outboxIds = [
      oldSentOutboxRes.insertId,
      recentSentOutboxRes.insertId,
      oldPendingOutboxRes.insertId,
      oldFailedOutboxRes.insertId,
    ];

    const runtime = createWorkerRuntime({
      config,
      logger,
      db,
      pool,
      pollOutboxBatch: false,
    });

    try {
      await runtime.start();
      const schedulers =
        await runtime.queues.maintenanceQueue.getJobSchedulers();
      expect(
        schedulers.some((s) => s.key === PRUNE_AND_EXPIRE_SCHEDULER_ID),
      ).toBe(true);

      await runtime.queues.maintenanceQueue.add("prune-and-expire", {
        triggeredAt: new Date().toISOString(),
      });

      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const [couponRow] = await db
          .select({ active: coupons.active })
          .from(coupons)
          .where(eq(coupons.id, expiredCouponRes.insertId));
        if (couponRow?.active === false) {
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }

      const [expiredCoupon] = await db
        .select({ active: coupons.active })
        .from(coupons)
        .where(eq(coupons.id, expiredCouponRes.insertId));
      const [activeCoupon] = await db
        .select({ active: coupons.active })
        .from(coupons)
        .where(eq(coupons.id, activeCouponRes.insertId));
      expect(expiredCoupon?.active).toBe(false);
      expect(activeCoupon?.active).toBe(true);

      const remainingEvents = await db
        .select({ id: processedEvents.id })
        .from(processedEvents)
        .where(inArray(processedEvents.id, eventIds));
      expect(remainingEvents.map((e) => e.id)).toEqual([
        recentEventRes.insertId,
      ]);

      const remainingOutbox = await db
        .select({ id: outbox.id, status: outbox.status })
        .from(outbox)
        .where(inArray(outbox.id, outboxIds));
      expect(remainingOutbox.map((o) => o.id).sort((a, b) => a - b)).toEqual(
        [
          recentSentOutboxRes.insertId,
          oldPendingOutboxRes.insertId,
          oldFailedOutboxRes.insertId,
        ].sort((a, b) => a - b),
      );

      // Re-running is idempotent and yields 0 changes on our already-pruned dataset
      const secondRun = await pruneAndExpireRecords(db);
      expect(secondRun.deactivatedCoupons).toBe(0);
    } finally {
      await runtime.queues.emailQueue
        .obliterate({ force: true })
        .catch(() => {});
      await runtime.queues.maintenanceQueue
        .obliterate({ force: true })
        .catch(() => {});
      await runtime.stop();

      await db.delete(outbox).where(inArray(outbox.id, outboxIds));
      await db
        .delete(processedEvents)
        .where(inArray(processedEvents.id, eventIds));
      await db.delete(coupons).where(inArray(coupons.id, couponIds));
      await pool.end();
    }
  });
});
