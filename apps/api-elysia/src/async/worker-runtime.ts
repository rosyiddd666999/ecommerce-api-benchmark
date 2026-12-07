import { type Job, Worker } from "bullmq";
import type Redis from "ioredis";
import type { Pool } from "mysql2/promise";
import type { Transporter } from "nodemailer";
import type { AppConfig } from "../config/env";
import { createDb, type Database } from "../db";
import type { AppLogger } from "../logging/logger";
import { sanitizeErrorForLog } from "../logging/logger";
import {
  createOutboxEmailProcessor,
  createSmtpTransporter,
} from "./email-sender";
import {
  createMaintenanceJobProcessor,
  registerMaintenanceSchedulers,
} from "./maintenance-jobs";
import { createOutboxRelay } from "./outbox-relay";
import {
  createBullMqConnection,
  createQueues,
  EMAIL_QUEUE_NAME,
  type EmailOutboxJobData,
  MAINTENANCE_QUEUE_NAME,
  type MaintenanceJobData,
  type MaintenanceJobName,
  type QueueBundle,
  quitRedisQuietly,
} from "./queues";

export interface WorkerRuntimeOptions {
  config: AppConfig;
  logger: AppLogger;
  db?: Database;
  pool?: Pool;
  transporter?: Transporter;
  outboxPollIntervalMs?: number;
  emailConcurrency?: number;
  autorun?: boolean;
  onEmailJob?: (job: Job<EmailOutboxJobData>) => Promise<unknown>;
  onMaintenanceJob?: (
    job: Job<MaintenanceJobData, unknown, MaintenanceJobName>,
  ) => Promise<unknown>;
  pollOutboxBatch?: (() => Promise<number>) | false;
  registerSchedulers?:
    | ((maintenanceQueue: QueueBundle["maintenanceQueue"]) => Promise<void>)
    | false;
  onBeforeClose?: () => Promise<void>;
}

export interface WorkerRuntime {
  readonly db: Database;
  readonly queues: QueueBundle;
  readonly emailWorker: Worker<EmailOutboxJobData>;
  readonly maintenanceWorker: Worker<
    MaintenanceJobData,
    unknown,
    MaintenanceJobName
  >;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export function createWorkerRuntime(
  options: WorkerRuntimeOptions,
): WorkerRuntime {
  const { config, logger } = options;
  const ownsDbPool = options.db === undefined;
  const dbResources = options.db
    ? { db: options.db, pool: options.pool }
    : createDb(config.database.url, config.database.poolSize);

  const queues = createQueues({
    redisUrl: config.redis.url,
    redisPassword: config.redis.password,
    prefix: config.queue.prefix,
  });

  const ownsTransporter =
    options.onEmailJob === undefined && options.transporter === undefined;
  const transporter =
    options.transporter ??
    (options.onEmailJob === undefined
      ? createSmtpTransporter(config.email)
      : undefined);

  const defaultEmailProcessor = transporter
    ? createOutboxEmailProcessor({
        db: dbResources.db,
        transporter,
        from: config.email.from,
        logger,
      })
    : undefined;

  const defaultMaintenanceProcessor =
    options.onMaintenanceJob === undefined
      ? createMaintenanceJobProcessor({
          db: dbResources.db,
          logger,
        })
      : undefined;

  const emailWorkerConn: Redis = createBullMqConnection({
    url: config.redis.url,
    password: config.redis.password,
  });
  const maintenanceWorkerConn: Redis = createBullMqConnection({
    url: config.redis.url,
    password: config.redis.password,
  });

  const emailWorker = new Worker<EmailOutboxJobData>(
    EMAIL_QUEUE_NAME,
    async (job) => {
      if (options.onEmailJob) {
        return options.onEmailJob(job);
      }
      if (defaultEmailProcessor) {
        return defaultEmailProcessor(job);
      }
      return { skipped: true };
    },
    {
      connection: emailWorkerConn,
      prefix: config.queue.prefix,
      concurrency: options.emailConcurrency ?? 5,
      autorun: options.autorun ?? true,
    },
  );

  const maintenanceWorker = new Worker<
    MaintenanceJobData,
    unknown,
    MaintenanceJobName
  >(
    MAINTENANCE_QUEUE_NAME,
    async (job) => {
      if (options.onMaintenanceJob) {
        return options.onMaintenanceJob(job);
      }
      if (defaultMaintenanceProcessor) {
        return defaultMaintenanceProcessor(job);
      }
      return { skipped: true };
    },
    {
      connection: maintenanceWorkerConn,
      prefix: config.queue.prefix,
      concurrency: 1,
      autorun: options.autorun ?? true,
    },
  );

  emailWorker.on("failed", (job, err) => {
    logger.error(
      {
        job_id: job?.id,
        topic: job?.data?.topic,
        attempts_made: job?.attemptsMade,
        err: sanitizeErrorForLog(err),
      },
      "BullMQ email job failed",
    );
  });

  emailWorker.on("error", (err) => {
    logger.error(
      { err: sanitizeErrorForLog(err) },
      "BullMQ email worker error",
    );
  });

  maintenanceWorker.on("failed", (job, err) => {
    logger.error(
      {
        job_id: job?.id,
        job_name: job?.name,
        err: sanitizeErrorForLog(err),
      },
      "BullMQ maintenance job failed",
    );
  });

  maintenanceWorker.on("error", (err) => {
    logger.error(
      { err: sanitizeErrorForLog(err) },
      "BullMQ maintenance worker error",
    );
  });

  const pollOutboxBatch =
    options.pollOutboxBatch === false
      ? null
      : (options.pollOutboxBatch ??
        createOutboxRelay({
          db: dbResources.db,
          emailQueue: queues.emailQueue,
          logger,
        }));

  const pollIntervalMs = options.outboxPollIntervalMs ?? 1_000;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let activePollPromise: Promise<void> | null = null;
  let started = false;
  let stopPromise: Promise<void> | null = null;

  const runPollCycle = (): Promise<void> => {
    if (!pollOutboxBatch || stopPromise || activePollPromise) {
      return activePollPromise ?? Promise.resolve();
    }

    activePollPromise = (async () => {
      try {
        await pollOutboxBatch();
      } catch (error) {
        logger.error(
          { err: sanitizeErrorForLog(error) },
          "Outbox relay poll cycle failed",
        );
      } finally {
        activePollPromise = null;
      }
    })();

    return activePollPromise;
  };

  return {
    db: dbResources.db,
    queues,
    emailWorker,
    maintenanceWorker,

    async start(): Promise<void> {
      if (started || stopPromise) {
        return;
      }
      started = true;

      const registerSchedulers =
        options.registerSchedulers === false
          ? null
          : (options.registerSchedulers ?? registerMaintenanceSchedulers);

      if (registerSchedulers) {
        await registerSchedulers(queues.maintenanceQueue);
      }

      if (stopPromise) {
        return;
      }

      if (pollOutboxBatch) {
        await runPollCycle();
        pollTimer = setInterval(() => {
          void runPollCycle();
        }, pollIntervalMs);
      }

      logger.info(
        {
          prefix: config.queue.prefix,
          poll_interval_ms: pollIntervalMs,
        },
        "Worker runtime started",
      );
    },

    async stop(): Promise<void> {
      if (stopPromise) {
        return stopPromise;
      }

      stopPromise = (async () => {
        logger.info("Stopping worker runtime");

        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }

        if (activePollPromise) {
          await activePollPromise;
        }

        await Promise.allSettled([
          emailWorker.close(),
          maintenanceWorker.close(),
        ]);
        await queues.close();

        if (options.onBeforeClose) {
          await Promise.allSettled([options.onBeforeClose()]);
        }

        await Promise.allSettled([
          quitRedisQuietly(emailWorkerConn),
          quitRedisQuietly(maintenanceWorkerConn),
        ]);

        if (ownsTransporter && transporter) {
          transporter.close();
        }

        if (ownsDbPool && dbResources.pool) {
          await Promise.allSettled([dbResources.pool.end()]);
        }
      })();

      return stopPromise;
    },
  };
}
