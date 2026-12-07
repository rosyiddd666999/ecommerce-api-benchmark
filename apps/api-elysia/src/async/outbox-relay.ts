import type { Queue } from "bullmq";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { OutboxTopic } from "../commerce/outbox";
import type { Database } from "../db";
import { outbox } from "../db/schema/async";
import type { AppLogger } from "../logging/logger";
import { sanitizeErrorForLog } from "../logging/logger";
import { buildOutboxJobId, type EmailOutboxJobData } from "./queues";

export const MAX_OUTBOX_ENQUEUE_ATTEMPTS = 5;
export const DEFAULT_OUTBOX_BATCH_SIZE = 50;
export const DEFAULT_OUTBOX_BASE_BACKOFF_MS = 1_000;

export interface ClaimedOutboxRow {
  id: number;
  topic: OutboxTopic;
  payload: Record<string, unknown>;
  attempts: number;
}

export interface OutboxFailureDecision {
  status: "pending" | "failed";
  attempts: number;
  availableAt: Date;
  lastError: string;
}

export interface OutboxRelayStore {
  claimPendingBatch(limit: number): Promise<ClaimedOutboxRow[]>;
  markSent(id: number, attempts: number): Promise<void>;
  markFailure(id: number, decision: OutboxFailureDecision): Promise<void>;
}

/**
 * Compute exponential backoff delay in milliseconds for failed outbox enqueue attempts.
 */
export function calculateOutboxRetryDelayMs(
  attempts: number,
  baseBackoffMs = DEFAULT_OUTBOX_BASE_BACKOFF_MS,
): number {
  const exponent = Math.max(0, attempts - 1);
  return baseBackoffMs * 2 ** exponent;
}

function truncateErrorMessage(err: unknown): string {
  const sanitized = sanitizeErrorForLog(err);
  const raw =
    typeof sanitized.message === "string" && sanitized.message.length > 0
      ? sanitized.message
      : "Unknown outbox relay error";
  return raw.slice(0, 500);
}

/**
 * Determine the next outbox row state after an enqueue failure.
 * Moves rows to terminal `failed` after reaching `maxAttempts`.
 */
export function buildOutboxFailureDecision(
  currentAttempts: number,
  error: unknown,
  options: {
    maxAttempts?: number;
    baseBackoffMs?: number;
    now?: Date;
  } = {},
): OutboxFailureDecision {
  const maxAttempts = options.maxAttempts ?? MAX_OUTBOX_ENQUEUE_ATTEMPTS;
  const baseBackoffMs = options.baseBackoffMs ?? DEFAULT_OUTBOX_BASE_BACKOFF_MS;
  const now = options.now ?? new Date();
  const nextAttempts = currentAttempts + 1;
  const lastError = truncateErrorMessage(error);

  if (nextAttempts >= maxAttempts) {
    return {
      status: "failed",
      attempts: nextAttempts,
      availableAt: now,
      lastError,
    };
  }

  const delayMs = calculateOutboxRetryDelayMs(nextAttempts, baseBackoffMs);
  return {
    status: "pending",
    attempts: nextAttempts,
    availableAt: new Date(now.getTime() + delayMs),
    lastError,
  };
}

/**
 * MySQL-backed outbox store claiming due rows with SELECT ... FOR UPDATE SKIP LOCKED.
 */
export function createMySqlOutboxRelayStore(db: Database): OutboxRelayStore {
  return {
    async claimPendingBatch(limit: number): Promise<ClaimedOutboxRow[]> {
      return db.transaction(async (tx) => {
        const rows = await tx
          .select({
            id: outbox.id,
            topic: outbox.topic,
            payload: outbox.payload,
            attempts: outbox.attempts,
          })
          .from(outbox)
          .where(
            and(
              eq(outbox.status, "pending"),
              lte(outbox.availableAt, sql`NOW(3)`),
            ),
          )
          .orderBy(asc(outbox.id))
          .limit(limit)
          .for("update", { skipLocked: true });

        if (rows.length === 0) {
          return [];
        }

        const ids = rows.map((row) => row.id);
        await tx
          .update(outbox)
          .set({ status: "processing" })
          .where(inArray(outbox.id, ids));

        return rows.map((row) => ({
          id: row.id,
          topic: row.topic as OutboxTopic,
          payload:
            row.payload && typeof row.payload === "object" ? row.payload : {},
          attempts: row.attempts,
        }));
      });
    },

    async markSent(id: number, attempts: number): Promise<void> {
      await db
        .update(outbox)
        .set({
          status: "sent",
          attempts,
          processedAt: sql`NOW(3)`,
          lastError: null,
        })
        .where(eq(outbox.id, id));
    },

    async markFailure(
      id: number,
      decision: OutboxFailureDecision,
    ): Promise<void> {
      await db
        .update(outbox)
        .set({
          status: decision.status,
          attempts: decision.attempts,
          availableAt: decision.availableAt,
          lastError: decision.lastError,
        })
        .where(eq(outbox.id, id));
    },
  };
}

export interface CreateOutboxRelayOptions {
  db?: Database;
  store?: OutboxRelayStore;
  emailQueue: Pick<Queue<EmailOutboxJobData>, "add">;
  logger: AppLogger;
  batchSize?: number;
  maxAttempts?: number;
  baseBackoffMs?: number;
  now?: () => Date;
}

/**
 * Create an outbox relay polling due rows and enqueueing idempotent BullMQ email jobs.
 */
export function createOutboxRelay(
  options: CreateOutboxRelayOptions,
): () => Promise<number> {
  const store =
    options.store ??
    (() => {
      if (!options.db) {
        throw new Error("createOutboxRelay requires either store or db");
      }
      return createMySqlOutboxRelayStore(options.db);
    })();
  const batchSize = options.batchSize ?? DEFAULT_OUTBOX_BATCH_SIZE;
  const maxAttempts = options.maxAttempts ?? MAX_OUTBOX_ENQUEUE_ATTEMPTS;
  const baseBackoffMs = options.baseBackoffMs ?? DEFAULT_OUTBOX_BASE_BACKOFF_MS;
  const nowFn = options.now ?? (() => new Date());

  return async (): Promise<number> => {
    const claimed = await store.claimPendingBatch(batchSize);
    if (claimed.length === 0) {
      return 0;
    }

    let dispatched = 0;

    for (const row of claimed) {
      try {
        await options.emailQueue.add(
          row.topic,
          {
            outboxId: row.id,
            topic: row.topic,
            payload: row.payload,
          },
          {
            jobId: buildOutboxJobId(row.id),
          },
        );

        await store.markSent(row.id, row.attempts + 1);
        dispatched++;
      } catch (error) {
        const decision = buildOutboxFailureDecision(row.attempts, error, {
          maxAttempts,
          baseBackoffMs,
          now: nowFn(),
        });

        await store.markFailure(row.id, decision);

        options.logger.error(
          {
            outbox_id: row.id,
            topic: row.topic,
            attempts: decision.attempts,
            terminal_failure: decision.status === "failed",
            err: sanitizeErrorForLog(error),
          },
          decision.status === "failed"
            ? "Outbox event reached max attempts and was marked failed"
            : "Failed to enqueue outbox event; scheduled retry with backoff",
        );
      }
    }

    return dispatched;
  };
}
