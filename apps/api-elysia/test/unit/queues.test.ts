import { describe, expect, it } from "bun:test";
import {
  buildOutboxJobId,
  createBullMqConnection,
  createQueues,
  DEFAULT_EMAIL_JOB_OPTIONS,
  EMAIL_QUEUE_NAME,
  MAINTENANCE_QUEUE_NAME,
} from "../../src/async/queues";

describe("BullMQ queue definitions and connections (unit)", () => {
  it("formats colon-free outbox job IDs and enforces DLQ retention defaults", () => {
    expect(EMAIL_QUEUE_NAME).toBe("email");
    expect(MAINTENANCE_QUEUE_NAME).toBe("maintenance");
    expect(buildOutboxJobId(42)).toBe("outbox-42");
    expect(buildOutboxJobId(42).includes(":")).toBe(false);
    expect(() => buildOutboxJobId(0)).toThrow();
    expect(() => buildOutboxJobId(-1)).toThrow();

    expect(DEFAULT_EMAIL_JOB_OPTIONS.attempts).toBe(3);
    expect(DEFAULT_EMAIL_JOB_OPTIONS.removeOnFail).toBe(false);
  });

  it("configures BullMQ Redis connections with maxRetriesPerRequest=null and closes cleanly without connecting", async () => {
    const conn = createBullMqConnection({ url: "redis://127.0.0.1:6399" });
    expect(conn.options.maxRetriesPerRequest).toBeNull();
    expect(conn.options.enableOfflineQueue).toBe(true);
    conn.disconnect();

    const bundle = createQueues({
      redisUrl: "redis://127.0.0.1:6399",
      prefix: "unit-test",
    });
    expect(bundle.emailQueue.name).toBe("email");
    expect(bundle.maintenanceQueue.name).toBe("maintenance");
    await bundle.close();
  });
});
