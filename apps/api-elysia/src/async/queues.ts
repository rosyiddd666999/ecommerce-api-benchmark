import { type JobsOptions, Queue } from "bullmq";
import type Redis from "ioredis";
import type { OutboxTopic } from "../commerce/outbox";
import { createRedisClient } from "../redis/client";

export const EMAIL_QUEUE_NAME = "email";
export const MAINTENANCE_QUEUE_NAME = "maintenance";

export type MaintenanceJobName = "expire-pending-orders" | "prune-and-expire";

export interface EmailOutboxJobData {
  outboxId: number;
  topic: OutboxTopic;
  payload: Record<string, unknown>;
}

export interface MaintenanceJobData {
  triggeredAt: string;
}

export const DEFAULT_EMAIL_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: {
    type: "exponential",
    delay: 1_000,
  },
  removeOnComplete: { count: 1_000 },
  // Retain exhausted jobs for DLQ inspection via queue.getFailed().
  removeOnFail: false,
};

export const DEFAULT_MAINTENANCE_JOB_OPTIONS: JobsOptions = {
  attempts: 2,
  backoff: {
    type: "exponential",
    delay: 2_000,
  },
  removeOnComplete: { count: 100 },
  removeOnFail: { count: 100 },
};

/**
 * BullMQ custom job IDs disallow ':' characters; format as "outbox-<id>".
 */
export function buildOutboxJobId(outboxId: number): string {
  if (!Number.isSafeInteger(outboxId) || outboxId < 1) {
    throw new Error(`Invalid outboxId for BullMQ jobId: ${outboxId}`);
  }
  return `outbox-${outboxId}`;
}

export interface BullMqRedisOptions {
  url: string;
  password?: string;
}

/**
 * Create a dedicated ioredis client configured safely for BullMQ Queue/Worker blocking commands.
 */
export function createBullMqConnection(options: BullMqRedisOptions): Redis {
  const client = createRedisClient({
    url: options.url,
    password: options.password,
    enableOfflineQueue: true,
    maxRetriesPerRequest: null,
  });
  // Suppress unhandled ioredis error events during offline unit tests or transient reconnects.
  client.on("error", () => {});
  return client;
}

export async function quitRedisQuietly(client: Redis): Promise<void> {
  if (client.status === "end") {
    return;
  }
  try {
    await client.quit();
  } catch {
    client.disconnect();
  }
}

export interface QueueDepthMetric {
  queue: string;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  completed: number;
}

export interface QueueBundle {
  emailQueue: Queue<EmailOutboxJobData>;
  maintenanceQueue: Queue<MaintenanceJobData, unknown, MaintenanceJobName>;
  getQueueDepths(): Promise<QueueDepthMetric[]>;
  close(): Promise<void>;
}

export interface CreateQueuesOptions {
  redisUrl: string;
  redisPassword?: string;
  prefix: string;
  emailJobOptions?: JobsOptions;
}

export function createQueues(options: CreateQueuesOptions): QueueBundle {
  const emailConnection = createBullMqConnection({
    url: options.redisUrl,
    password: options.redisPassword,
  });
  const maintenanceConnection = createBullMqConnection({
    url: options.redisUrl,
    password: options.redisPassword,
  });

  const emailQueue = new Queue<EmailOutboxJobData>(EMAIL_QUEUE_NAME, {
    connection: emailConnection,
    prefix: options.prefix,
    defaultJobOptions: options.emailJobOptions ?? DEFAULT_EMAIL_JOB_OPTIONS,
  });
  emailQueue.on("error", () => {});

  const maintenanceQueue = new Queue<
    MaintenanceJobData,
    unknown,
    MaintenanceJobName
  >(MAINTENANCE_QUEUE_NAME, {
    connection: maintenanceConnection,
    prefix: options.prefix,
    defaultJobOptions: DEFAULT_MAINTENANCE_JOB_OPTIONS,
  });
  maintenanceQueue.on("error", () => {});

  return {
    emailQueue,
    maintenanceQueue,
    async getQueueDepths(): Promise<QueueDepthMetric[]> {
      const [emailCounts, maintCounts] = await Promise.all([
        emailQueue.getJobCounts(
          "waiting",
          "active",
          "delayed",
          "failed",
          "completed",
        ),
        maintenanceQueue.getJobCounts(
          "waiting",
          "active",
          "delayed",
          "failed",
          "completed",
        ),
      ]);

      return [
        {
          queue: EMAIL_QUEUE_NAME,
          waiting: emailCounts.waiting ?? 0,
          active: emailCounts.active ?? 0,
          delayed: emailCounts.delayed ?? 0,
          failed: emailCounts.failed ?? 0,
          completed: emailCounts.completed ?? 0,
        },
        {
          queue: MAINTENANCE_QUEUE_NAME,
          waiting: maintCounts.waiting ?? 0,
          active: maintCounts.active ?? 0,
          delayed: maintCounts.delayed ?? 0,
          failed: maintCounts.failed ?? 0,
          completed: maintCounts.completed ?? 0,
        },
      ];
    },
    async close(): Promise<void> {
      await Promise.allSettled([emailQueue.close(), maintenanceQueue.close()]);
      await Promise.allSettled([
        quitRedisQuietly(emailConnection),
        quitRedisQuietly(maintenanceConnection),
      ]);
    },
  };
}
