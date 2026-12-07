import { describe, expect, it } from "bun:test";
import type { Job } from "bullmq";
import {
  createOutboxEmailProcessor,
  renderOutboxEmail,
} from "../../src/async/email-sender";
import {
  buildOutboxFailureDecision,
  type ClaimedOutboxRow,
  calculateOutboxRetryDelayMs,
  createOutboxRelay,
  type OutboxFailureDecision,
  type OutboxRelayStore,
} from "../../src/async/outbox-relay";
import type { EmailOutboxJobData } from "../../src/async/queues";
import type { OutboxTopic } from "../../src/commerce/outbox";
import { createLogger } from "../../src/logging/logger";

describe("Outbox relay and email renderer (unit)", () => {
  it("computes exponential backoff and marks rows failed after 5 enqueue attempts", async () => {
    expect(calculateOutboxRetryDelayMs(1, 1_000)).toBe(1_000);
    expect(calculateOutboxRetryDelayMs(2, 1_000)).toBe(2_000);
    expect(calculateOutboxRetryDelayMs(3, 1_000)).toBe(4_000);
    expect(calculateOutboxRetryDelayMs(4, 1_000)).toBe(8_000);

    const fixedNow = new Date("2026-12-07T00:00:00.000Z");
    const retryDecision = buildOutboxFailureDecision(
      1,
      new Error("Redis temporarily down"),
      { maxAttempts: 5, baseBackoffMs: 1_000, now: fixedNow },
    );
    expect(retryDecision.status).toBe("pending");
    expect(retryDecision.attempts).toBe(2);
    expect(retryDecision.availableAt.getTime()).toBe(
      fixedNow.getTime() + 2_000,
    );

    const terminalDecision = buildOutboxFailureDecision(
      4,
      new Error("Redis unavailable"),
      { maxAttempts: 5, baseBackoffMs: 1_000, now: fixedNow },
    );
    expect(terminalDecision.status).toBe("failed");
    expect(terminalDecision.attempts).toBe(5);

    const claimedRows: ClaimedOutboxRow[] = [
      {
        id: 41,
        topic: "email.order_created",
        payload: { order_id: 10 },
        attempts: 0,
      },
      {
        id: 42,
        topic: "email.order_paid",
        payload: { order_id: 11 },
        attempts: 4,
      },
    ];
    const sentRecords: Array<{ id: number; attempts: number }> = [];
    const failedRecords: Array<{
      id: number;
      decision: OutboxFailureDecision;
    }> = [];
    const addedJobs: Array<{ name: string; id: number; jobId?: string }> = [];

    const store: OutboxRelayStore = {
      claimPendingBatch: async () => claimedRows,
      markSent: async (id, attempts) => {
        sentRecords.push({ id, attempts });
      },
      markFailure: async (id, decision) => {
        failedRecords.push({ id, decision });
      },
    };

    const relay = createOutboxRelay({
      store,
      logger: createLogger({ enabled: false }),
      now: () => fixedNow,
      emailQueue: {
        add: async (name, data, opts) => {
          if (data.outboxId === 42) {
            throw new Error("Queue write failed");
          }
          addedJobs.push({
            name,
            id: data.outboxId,
            jobId: opts?.jobId,
          });
          return {} as Job<EmailOutboxJobData>;
        },
      },
    });

    const dispatched = await relay();
    expect(dispatched).toBe(1);
    expect(addedJobs).toEqual([
      { name: "email.order_created", id: 41, jobId: "outbox-41" },
    ]);
    expect(sentRecords).toEqual([{ id: 41, attempts: 1 }]);
    expect(failedRecords).toHaveLength(1);
    expect(failedRecords[0]?.id).toBe(42);
    expect(failedRecords[0]?.decision.status).toBe("failed");
    expect(failedRecords[0]?.decision.attempts).toBe(5);
  });

  it("renders all five transactional outbox email topics and avoids logging PII", async () => {
    const topics: OutboxTopic[] = [
      "email.order_created",
      "email.order_paid",
      "email.payment_failed",
      "email.order_cancelled",
      "email.order_refunded",
    ];

    for (const topic of topics) {
      const rendered = renderOutboxEmail(topic, {
        orderId: 505,
        customerEmail: "buyer@example.com",
        customerName: "Siti <Admin>",
        total: 150_000,
        reason:
          topic === "email.order_cancelled" ? "expired_unpaid" : undefined,
      });

      expect(rendered.subject).toContain("#505");
      expect(rendered.text).toContain("Siti <Admin>");
      expect(rendered.html).toContain("Siti &lt;Admin&gt;");
      if (topic === "email.order_cancelled") {
        expect(rendered.text).toContain("24 hours");
      }
    }

    const sentMailPayloads: Array<Record<string, unknown>> = [];
    const loggedEntries: Array<Record<string, unknown>> = [];

    const mockLogger = {
      level: "info",
      fatal: () => {},
      error: () => {},
      warn: () => {},
      info: (obj: unknown) => {
        if (obj && typeof obj === "object") {
          loggedEntries.push(obj as Record<string, unknown>);
        }
      },
      debug: () => {},
      trace: () => {},
      child: () => mockLogger,
    };

    const processor = createOutboxEmailProcessor({
      from: "no-reply@example.test",
      logger: mockLogger as unknown as ReturnType<typeof createLogger>,
      loadOrderContext: async () => ({
        orderId: 505,
        customerEmail: "secret-recipient@example.com",
        customerName: "Secret Customer",
        total: 250_000,
      }),
      transporter: {
        sendMail: async (mailOptions) => {
          sentMailPayloads.push(mailOptions as Record<string, unknown>);
          return { messageId: "<msg-505@example.test>" };
        },
      },
    });

    const result = await processor({
      id: "outbox-99",
      data: {
        outboxId: 99,
        topic: "email.order_paid",
        payload: { order_id: 505 },
      },
    } as unknown as Job<EmailOutboxJobData>);

    expect(result.messageId).toBe("<msg-505@example.test>");
    expect(sentMailPayloads).toHaveLength(1);
    expect(sentMailPayloads[0]?.to).toBe("secret-recipient@example.com");
    expect(JSON.stringify(loggedEntries)).not.toContain(
      "secret-recipient@example.com",
    );
    expect(JSON.stringify(loggedEntries)).not.toContain("Secret Customer");
  });
});
