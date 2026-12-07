import { describe, expect, it } from "bun:test";
import { Worker } from "bullmq";
import {
  buildOutboxJobId,
  createBullMqConnection,
  createQueues,
  quitRedisQuietly,
} from "../../src/async/queues";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: BullMQ queues, retry backoff, and DLQ against Redis", () => {
  it("processes immediate jobs, retries failing jobs with backoff, and retains failed jobs in getFailed()", async () => {
    const config = loadIntegrationConfig();
    const prefix = `itq-${crypto.randomUUID().slice(0, 8)}`;

    const bundle = createQueues({
      redisUrl: config.redis.url,
      redisPassword: config.redis.password,
      prefix,
      emailJobOptions: {
        attempts: 2,
        backoff: { type: "fixed", delay: 50 },
        removeOnFail: false,
      },
    });

    const workerConn = createBullMqConnection({
      url: config.redis.url,
      password: config.redis.password,
    });

    const attemptsByOutboxId = new Map<number, number>();
    let completedPromiseResolve: (() => void) | undefined;
    const completedPromise = new Promise<void>((resolve) => {
      completedPromiseResolve = resolve;
    });
    let dlqPromiseResolve: (() => void) | undefined;
    const dlqPromise = new Promise<void>((resolve) => {
      dlqPromiseResolve = resolve;
    });

    const worker = new Worker(
      bundle.emailQueue.name,
      async (job) => {
        const current = (attemptsByOutboxId.get(job.data.outboxId) ?? 0) + 1;
        attemptsByOutboxId.set(job.data.outboxId, current);
        if (job.data.outboxId === 2) {
          throw new Error("Simulated permanent SMTP failure");
        }
        return { delivered: true };
      },
      {
        connection: workerConn,
        prefix,
      },
    );

    worker.on("completed", () => {
      completedPromiseResolve?.();
    });
    worker.on("failed", (_job, _err) => {
      if ((attemptsByOutboxId.get(2) ?? 0) >= 2) {
        dlqPromiseResolve?.();
      }
    });

    try {
      await bundle.emailQueue.add(
        "email.order_created",
        {
          outboxId: 1,
          topic: "email.order_created",
          payload: { order_id: 10 },
        },
        { jobId: buildOutboxJobId(1) },
      );

      await bundle.emailQueue.add(
        "email.order_paid",
        {
          outboxId: 2,
          topic: "email.order_paid",
          payload: { order_id: 20 },
        },
        { jobId: buildOutboxJobId(2) },
      );

      await Promise.all([completedPromise, dlqPromise]);

      // Small yield for BullMQ state flush into failed zset
      await new Promise((r) => setTimeout(r, 80));

      expect(attemptsByOutboxId.get(1)).toBe(1);
      expect(attemptsByOutboxId.get(2)).toBe(2);

      const failedJobs = await bundle.emailQueue.getFailed();
      expect(failedJobs.length).toBe(1);
      expect(failedJobs[0]?.data.outboxId).toBe(2);

      const depths = await bundle.getQueueDepths();
      const emailDepth = depths.find((d) => d.queue === "email");
      expect(emailDepth?.failed).toBe(1);
      expect(emailDepth?.completed).toBe(1);
    } finally {
      await worker.close();
      await quitRedisQuietly(workerConn);
      await bundle.emailQueue.obliterate({ force: true }).catch(() => {});
      await bundle.maintenanceQueue.obliterate({ force: true }).catch(() => {});
      await bundle.close();
    }
  });
});
