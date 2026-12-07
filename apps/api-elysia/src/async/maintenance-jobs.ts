import type { Job } from "bullmq";
import { and, asc, eq, lt, lte, sql } from "drizzle-orm";
import { restoreOrderStockTx } from "../commerce/order-stock";
import { insertOutboxEvent } from "../commerce/outbox";
import type { Database } from "../db";
import { outbox, processedEvents } from "../db/schema/async";
import { coupons, orders } from "../db/schema/commerce";
import type { AppLogger } from "../logging/logger";
import {
  DEFAULT_MAINTENANCE_JOB_OPTIONS,
  type MaintenanceJobData,
  type MaintenanceJobName,
  type QueueBundle,
} from "./queues";

export const EXPIRE_PENDING_ORDERS_SCHEDULER_ID: MaintenanceJobName =
  "expire-pending-orders";
export const EXPIRE_PENDING_ORDERS_CRON = "*/15 * * * *";
export const PRUNE_AND_EXPIRE_SCHEDULER_ID: MaintenanceJobName =
  "prune-and-expire";
export const PRUNE_AND_EXPIRE_CRON = "0 * * * *";
export const DEFAULT_EXPIRE_PENDING_OLDER_THAN_HOURS = 24;
export const DEFAULT_EXPIRE_PENDING_BATCH_SIZE = 100;
export const DEFAULT_PROCESSED_EVENTS_RETENTION_DAYS = 30;
export const DEFAULT_SENT_OUTBOX_RETENTION_DAYS = 7;

export interface ExpirePendingOrdersOptions {
  olderThanHours?: number;
  olderThanMs?: number;
  batchSize?: number;
  now?: Date;
}

export interface ExpirePendingOrdersResult {
  expiredCount: number;
  expiredOrderIds: number[];
  restoredProductIds: number[];
}

/**
 * Compute cutoff timestamp threshold for stale pending order expiration.
 */
export function calculatePendingOrderCutoff(options: {
  olderThanHours?: number;
  olderThanMs?: number;
  now?: Date;
}): Date {
  const now = options.now ?? new Date();
  const olderThanMs =
    options.olderThanMs ??
    (options.olderThanHours ?? DEFAULT_EXPIRE_PENDING_OLDER_THAN_HOURS) *
      3_600_000;
  return new Date(now.getTime() - olderThanMs);
}

/**
 * Expire unpaid pending orders older than the configured cutoff atomically,
 * restoring product inventory and enqueueing cancellation outbox emails.
 */
export async function expirePendingOrders(
  db: Database,
  options: ExpirePendingOrdersOptions = {},
): Promise<ExpirePendingOrdersResult> {
  const batchSize = options.batchSize ?? DEFAULT_EXPIRE_PENDING_BATCH_SIZE;
  const olderThanMs =
    options.olderThanMs ??
    (options.olderThanHours ?? DEFAULT_EXPIRE_PENDING_OLDER_THAN_HOURS) *
      3_600_000;

  const cutoffExpr = options.now
    ? new Date(options.now.getTime() - olderThanMs)
    : sql`TIMESTAMPADD(MICROSECOND, ${-Math.trunc(olderThanMs * 1000)}, NOW(3))`;

  const candidates = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.status, "pending"), lte(orders.createdAt, cutoffExpr)))
    .orderBy(asc(orders.id))
    .limit(batchSize);

  const expiredOrderIds: number[] = [];
  const touchedProductSet = new Set<number>();

  for (const candidate of candidates) {
    const outcome = await db.transaction(async (tx) => {
      const [orderRow] = await tx
        .select({
          id: orders.id,
          userId: orders.userId,
          status: orders.status,
          total: orders.total,
        })
        .from(orders)
        .where(eq(orders.id, candidate.id))
        .limit(1)
        .for("update");

      if (orderRow?.status !== "pending") {
        return null;
      }

      const restoredProductIds = await restoreOrderStockTx(tx, orderRow.id);

      await tx
        .update(orders)
        .set({
          status: "expired",
          paymentStatus: "expired",
          expiredAt: sql`NOW(3)`,
        })
        .where(eq(orders.id, orderRow.id));

      await insertOutboxEvent(tx, {
        topic: "email.order_cancelled",
        payload: {
          order_id: orderRow.id,
          user_id: orderRow.userId,
          total: orderRow.total,
          reason: "expired_unpaid",
        },
      });

      return { orderId: orderRow.id, restoredProductIds };
    });

    if (outcome) {
      expiredOrderIds.push(outcome.orderId);
      for (const productId of outcome.restoredProductIds) {
        touchedProductSet.add(productId);
      }
    }
  }

  return {
    expiredCount: expiredOrderIds.length,
    expiredOrderIds,
    restoredProductIds: Array.from(touchedProductSet).sort((a, b) => a - b),
  };
}

export interface PruneAndExpireOptions {
  processedEventsRetentionDays?: number;
  sentOutboxRetentionDays?: number;
  now?: Date;
}

export interface PruneAndExpireResult {
  deactivatedCoupons: number;
  deletedProcessedEvents: number;
  deletedSentOutbox: number;
}

/**
 * Compute cutoff timestamp `days` before `now`.
 */
export function calculateRetentionCutoff(days: number, now = new Date()): Date {
  return new Date(now.getTime() - days * 86_400_000);
}

/**
 * Deactivate expired coupons and prune aged processed_events (>30d) and sent outbox (>7d) rows.
 */
export async function pruneAndExpireRecords(
  db: Database,
  options: PruneAndExpireOptions = {},
): Promise<PruneAndExpireResult> {
  const processedEventsDays =
    options.processedEventsRetentionDays ??
    DEFAULT_PROCESSED_EVENTS_RETENTION_DAYS;
  const sentOutboxDays =
    options.sentOutboxRetentionDays ?? DEFAULT_SENT_OUTBOX_RETENTION_DAYS;

  const couponNowExpr = options.now ?? sql`NOW(3)`;
  const processedEventsCutoff = options.now
    ? calculateRetentionCutoff(processedEventsDays, options.now)
    : sql`DATE_SUB(NOW(3), INTERVAL ${processedEventsDays} DAY)`;
  const sentOutboxCutoff = options.now
    ? calculateRetentionCutoff(sentOutboxDays, options.now)
    : sql`DATE_SUB(NOW(3), INTERVAL ${sentOutboxDays} DAY)`;

  const [couponResult] = await db
    .update(coupons)
    .set({ active: false })
    .where(and(eq(coupons.active, true), lt(coupons.expiresAt, couponNowExpr)));

  const [eventsResult] = await db
    .delete(processedEvents)
    .where(lt(processedEvents.processedAt, processedEventsCutoff));

  const [outboxResult] = await db
    .delete(outbox)
    .where(
      and(eq(outbox.status, "sent"), lt(outbox.processedAt, sentOutboxCutoff)),
    );

  return {
    deactivatedCoupons: Number(couponResult.affectedRows ?? 0),
    deletedProcessedEvents: Number(eventsResult.affectedRows ?? 0),
    deletedSentOutbox: Number(outboxResult.affectedRows ?? 0),
  };
}

/**
 * Idempotently register recurring BullMQ maintenance schedulers.
 */
export async function registerMaintenanceSchedulers(
  maintenanceQueue: Pick<QueueBundle["maintenanceQueue"], "upsertJobScheduler">,
): Promise<void> {
  await maintenanceQueue.upsertJobScheduler(
    EXPIRE_PENDING_ORDERS_SCHEDULER_ID,
    { pattern: EXPIRE_PENDING_ORDERS_CRON },
    {
      name: "expire-pending-orders",
      data: { triggeredAt: new Date().toISOString() },
      opts: DEFAULT_MAINTENANCE_JOB_OPTIONS,
    },
  );

  await maintenanceQueue.upsertJobScheduler(
    PRUNE_AND_EXPIRE_SCHEDULER_ID,
    { pattern: PRUNE_AND_EXPIRE_CRON },
    {
      name: "prune-and-expire",
      data: { triggeredAt: new Date().toISOString() },
      opts: DEFAULT_MAINTENANCE_JOB_OPTIONS,
    },
  );
}

export interface MaintenanceProcessorOptions {
  db: Database;
  logger: AppLogger;
  expireOptions?: ExpirePendingOrdersOptions;
  pruneOptions?: PruneAndExpireOptions;
  runExpirePendingOrders?: (
    db: Database,
    options?: ExpirePendingOrdersOptions,
  ) => Promise<ExpirePendingOrdersResult>;
  runPruneAndExpire?: (
    db: Database,
    options?: PruneAndExpireOptions,
  ) => Promise<PruneAndExpireResult>;
}

/**
 * Create the BullMQ maintenance worker job processor.
 */
export function createMaintenanceJobProcessor(
  options: MaintenanceProcessorOptions,
): (
  job: Job<MaintenanceJobData, unknown, MaintenanceJobName>,
) => Promise<unknown> {
  const expireRunner = options.runExpirePendingOrders ?? expirePendingOrders;
  const pruneRunner = options.runPruneAndExpire ?? pruneAndExpireRecords;

  return async (job) => {
    if (job.name === "expire-pending-orders") {
      const result = await expireRunner(options.db, options.expireOptions);
      options.logger.info(
        {
          job_id: job.id,
          job_name: job.name,
          expired_count: result.expiredCount,
        },
        "Completed pending order expiration maintenance job",
      );
      return result;
    }

    if (job.name === "prune-and-expire") {
      const result = await pruneRunner(options.db, options.pruneOptions);
      options.logger.info(
        {
          job_id: job.id,
          job_name: job.name,
          deactivated_coupons: result.deactivatedCoupons,
          deleted_processed_events: result.deletedProcessedEvents,
          deleted_sent_outbox: result.deletedSentOutbox,
        },
        "Completed coupon deactivation and record pruning maintenance job",
      );
      return result;
    }

    options.logger.warn(
      { job_id: job.id, job_name: job.name },
      "Unhandled maintenance job name",
    );
    return { skipped: true };
  };
}
