import { describe, expect, it } from "bun:test";
import net from "node:net";
import { eq } from "drizzle-orm";
import { createSmtpTransporter } from "../../src/async/email-sender";
import { createWorkerRuntime } from "../../src/async/worker-runtime";
import { createDb } from "../../src/db";
import { outbox } from "../../src/db/schema/async";
import { users } from "../../src/db/schema/auth";
import { orders } from "../../src/db/schema/commerce";
import { createLogger } from "../../src/logging/logger";
import { loadIntegrationConfig } from "./helpers/env";

interface CapturedSmtpMessage {
  mailFrom: string;
  rcptTo: string[];
  rawData: string;
}

async function startTestSmtpSink(): Promise<{
  port: number;
  messages: CapturedSmtpMessage[];
  close: () => Promise<void>;
}> {
  const messages: CapturedSmtpMessage[] = [];

  const server = net.createServer((socket) => {
    let buffer = "";
    let inData = false;
    let currentMailFrom = "";
    let currentRcptTo: string[] = [];
    let dataBuffer = "";

    socket.write("220 localhost ESMTP test-sink\r\n");

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");

      while (true) {
        if (inData) {
          const endIndex = buffer.indexOf("\r\n.\r\n");
          if (endIndex === -1) {
            break;
          }
          dataBuffer += buffer.slice(0, endIndex);
          buffer = buffer.slice(endIndex + 5);
          inData = false;
          messages.push({
            mailFrom: currentMailFrom,
            rcptTo: [...currentRcptTo],
            rawData: dataBuffer,
          });
          dataBuffer = "";
          socket.write("250 2.0.0 Ok: queued\r\n");
          continue;
        }

        const lineEnd = buffer.indexOf("\r\n");
        if (lineEnd === -1) {
          break;
        }

        const line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 2);
        const upper = line.toUpperCase();

        if (upper.startsWith("EHLO") || upper.startsWith("HELO")) {
          socket.write("250-localhost\r\n250 OK\r\n");
        } else if (upper.startsWith("MAIL FROM:")) {
          currentMailFrom = line.slice(10).trim();
          currentRcptTo = [];
          socket.write("250 OK\r\n");
        } else if (upper.startsWith("RCPT TO:")) {
          currentRcptTo.push(line.slice(8).trim());
          socket.write("250 OK\r\n");
        } else if (upper === "DATA") {
          inData = true;
          dataBuffer = "";
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
        } else if (upper === "QUIT") {
          socket.write("221 Bye\r\n");
          socket.end();
        } else {
          socket.write("250 OK\r\n");
        }
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected numeric port for test SMTP server");
  }

  return {
    port: address.port,
    messages,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

describe("Integration: Transactional outbox relay & email delivery", () => {
  it("relays pending outbox rows via FOR UPDATE SKIP LOCKED and sends SMTP email", async () => {
    const smtpSink = await startTestSmtpSink();
    const baseConfig = loadIntegrationConfig({
      QUEUE_PREFIX: `obx-${crypto.randomUUID().slice(0, 8)}`,
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(smtpSink.port),
      SMTP_USER: "",
      SMTP_PASSWORD: "",
      EMAIL_FROM: "store@example.test",
    });

    const { db, pool } = createDb(baseConfig.database.url, 4);
    const logger = createLogger({ enabled: false });
    const suffix = crypto.randomUUID().slice(0, 8);

    const [userInsert] = await db.insert(users).values({
      name: `Outbox User ${suffix}`,
      email: `outbox-${suffix}@example.test`,
      passwordHash: "hash",
      role: "customer",
      active: true,
    });
    const userId = userInsert.insertId;

    const [orderInsert] = await db.insert(orders).values({
      userId,
      status: "paid",
      paymentStatus: "paid",
      subtotal: 120_000,
      discount: 0,
      tax: 0,
      shippingPrice: 0,
      total: 120_000,
      shippingAddress: {
        recipient: "Outbox User",
        phone: "08123456789",
        street: "Jl. Raya 1",
        city: "Jakarta",
        postal_code: "10110",
        country: "ID",
      },
    });
    const orderId = orderInsert.insertId;

    const [outboxInsert] = await db.insert(outbox).values({
      topic: "email.order_paid",
      payload: {
        order_id: orderId,
        user_id: userId,
        total: 120_000,
      },
      status: "pending",
      attempts: 0,
    });
    const outboxId = outboxInsert.insertId;

    const runtime = createWorkerRuntime({
      config: baseConfig,
      logger,
      db,
      pool,
      outboxPollIntervalMs: 50,
    });

    try {
      await runtime.start();

      // Wait for outbox relay + SMTP delivery
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline && smtpSink.messages.length === 0) {
        await new Promise((r) => setTimeout(r, 50));
      }

      expect(smtpSink.messages).toHaveLength(1);
      expect(smtpSink.messages[0]?.rcptTo[0]).toContain(
        `outbox-${suffix}@example.test`,
      );
      expect(smtpSink.messages[0]?.rawData).toContain(
        `Subject: Payment confirmed for Order #${orderId}`,
      );

      const [updatedOutbox] = await db
        .select()
        .from(outbox)
        .where(eq(outbox.id, outboxId));
      expect(updatedOutbox?.status).toBe("sent");
      expect(updatedOutbox?.attempts).toBe(1);
      expect(updatedOutbox?.processedAt).not.toBeNull();
    } finally {
      await runtime.queues.emailQueue
        .obliterate({ force: true })
        .catch(() => {});
      await runtime.queues.maintenanceQueue
        .obliterate({ force: true })
        .catch(() => {});
      await runtime.stop();
      await smtpSink.close();
      await db.delete(outbox).where(eq(outbox.id, outboxId));
      await db.delete(orders).where(eq(orders.id, orderId));
      await db.delete(users).where(eq(users.id, userId));
      await pool.end();
    }
  });

  it("retries failed SMTP delivery and moves exhausted email job to DLQ (getFailed)", async () => {
    // Allocate and immediately close a TCP server to obtain an unbound refusing port
    const closedServer = net.createServer();
    await new Promise<void>((resolve) => {
      closedServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = closedServer.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Expected numeric closed port");
    }
    const deadSmtpPort = addr.port;
    await new Promise<void>((resolve) => closedServer.close(() => resolve()));

    const config = loadIntegrationConfig({
      QUEUE_PREFIX: `dlq-${crypto.randomUUID().slice(0, 8)}`,
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(deadSmtpPort),
      SMTP_USER: "",
      SMTP_PASSWORD: "",
      EMAIL_FROM: "store@example.test",
    });

    const { db, pool } = createDb(config.database.url, 4);
    const logger = createLogger({ enabled: false });
    const suffix = crypto.randomUUID().slice(0, 8);

    const [userInsert] = await db.insert(users).values({
      name: `DLQ User ${suffix}`,
      email: `dlq-${suffix}@example.test`,
      passwordHash: "hash",
      role: "customer",
      active: true,
    });
    const userId = userInsert.insertId;

    const [orderInsert] = await db.insert(orders).values({
      userId,
      status: "pending",
      paymentStatus: "pending",
      subtotal: 50_000,
      discount: 0,
      tax: 0,
      shippingPrice: 0,
      total: 50_000,
      shippingAddress: {
        recipient: "DLQ User",
        phone: "08123456789",
        street: "Jl. Test 2",
        city: "Bandung",
        postal_code: "40111",
        country: "ID",
      },
    });
    const orderId = orderInsert.insertId;

    const transporter = createSmtpTransporter(config.email);
    const runtime = createWorkerRuntime({
      config,
      logger,
      db,
      pool,
      transporter,
      pollOutboxBatch: false,
    });

    try {
      await runtime.start();

      await runtime.queues.emailQueue.add(
        "email.order_created",
        {
          outboxId: 9001,
          topic: "email.order_created",
          payload: { order_id: orderId },
        },
        {
          jobId: `outbox-dlq-${suffix}`,
          attempts: 2,
          backoff: { type: "fixed", delay: 25 },
          removeOnFail: false,
        },
      );

      const deadline = Date.now() + 10_000;
      let failedJobs = await runtime.queues.emailQueue.getFailed();
      while (Date.now() < deadline && failedJobs.length === 0) {
        await new Promise((r) => setTimeout(r, 50));
        failedJobs = await runtime.queues.emailQueue.getFailed();
      }

      expect(failedJobs).toHaveLength(1);
      expect(failedJobs[0]?.attemptsMade).toBe(2);
      expect(failedJobs[0]?.data.outboxId).toBe(9001);
    } finally {
      transporter.close();
      await runtime.queues.emailQueue
        .obliterate({ force: true })
        .catch(() => {});
      await runtime.queues.maintenanceQueue
        .obliterate({ force: true })
        .catch(() => {});
      await runtime.stop();
      await db.delete(orders).where(eq(orders.id, orderId));
      await db.delete(users).where(eq(users.id, userId));
      await pool.end();
    }
  });
});
