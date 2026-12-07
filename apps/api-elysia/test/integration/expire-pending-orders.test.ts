import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import {
  EXPIRE_PENDING_ORDERS_SCHEDULER_ID,
  expirePendingOrders,
  registerMaintenanceSchedulers,
} from "../../src/async/maintenance-jobs";
import { createWorkerRuntime } from "../../src/async/worker-runtime";
import { createDb } from "../../src/db";
import { outbox } from "../../src/db/schema/async";
import { users } from "../../src/db/schema/auth";
import { categories, products } from "../../src/db/schema/catalog";
import { orderItems, orders } from "../../src/db/schema/commerce";
import { createLogger } from "../../src/logging/logger";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Scheduled expiration of stale pending orders", () => {
  it("expires 24h+ pending orders atomically, restores inventory, ignores paid/fresh orders, and is idempotent", async () => {
    const config = loadIntegrationConfig({
      QUEUE_PREFIX: `exp-${crypto.randomUUID().slice(0, 8)}`,
    });
    const { db, pool } = createDb(config.database.url, 4);
    const logger = createLogger({ enabled: false });
    const suffix = crypto.randomUUID().slice(0, 8);

    const [userRes] = await db.insert(users).values({
      name: `Expire Test User ${suffix}`,
      email: `expire-${suffix}@example.test`,
      passwordHash: "hash",
      role: "customer",
      active: true,
    });
    const userId = userRes.insertId;

    const [catRes] = await db.insert(categories).values({
      name: `Expire Category ${suffix}`,
      slug: `expire-cat-${suffix}`,
    });
    const categoryId = catRes.insertId;

    const [prodRes] = await db.insert(products).values({
      categoryId,
      title: `Expire Product ${suffix}`,
      slug: `expire-prod-${suffix}`,
      description: "Test product for expiration restock",
      price: 50_000,
      quantity: 10,
      sold: 5,
      colors: ["black"],
      imageCoverKey: "products/test/cover.png",
      images: ["products/test/cover.png"],
      active: true,
    });
    const productId = prodRes.insertId;

    const now = Date.now();
    const twentySixHoursAgo = new Date(now - 26 * 3_600_000);
    const oneHourAgo = new Date(now - 1 * 3_600_000);
    const address = {
      recipient: "Expire User",
      phone: "08123456789",
      street: "Jl. Test 1",
      city: "Jakarta",
      postal_code: "10110",
      country: "ID",
    };

    const [staleOrderRes] = await db.insert(orders).values({
      userId,
      status: "pending",
      paymentStatus: "pending",
      subtotal: 100_000,
      discount: 0,
      tax: 0,
      shippingPrice: 0,
      total: 100_000,
      shippingAddress: address,
      createdAt: twentySixHoursAgo,
    });
    const staleOrderId = staleOrderRes.insertId;
    await db.insert(orderItems).values({
      orderId: staleOrderId,
      productId,
      productTitle: `Expire Product ${suffix}`,
      quantity: 2,
      unitPrice: 50_000,
      lineTotal: 100_000,
    });

    const [paidOrderRes] = await db.insert(orders).values({
      userId,
      status: "paid",
      paymentStatus: "paid",
      subtotal: 50_000,
      discount: 0,
      tax: 0,
      shippingPrice: 0,
      total: 50_000,
      shippingAddress: address,
      createdAt: twentySixHoursAgo,
      paidAt: twentySixHoursAgo,
    });
    const paidOrderId = paidOrderRes.insertId;
    await db.insert(orderItems).values({
      orderId: paidOrderId,
      productId,
      productTitle: `Expire Product ${suffix}`,
      quantity: 1,
      unitPrice: 50_000,
      lineTotal: 50_000,
    });

    const [freshOrderRes] = await db.insert(orders).values({
      userId,
      status: "pending",
      paymentStatus: "pending",
      subtotal: 50_000,
      discount: 0,
      tax: 0,
      shippingPrice: 0,
      total: 50_000,
      shippingAddress: address,
      createdAt: oneHourAgo,
    });
    const freshOrderId = freshOrderRes.insertId;
    await db.insert(orderItems).values({
      orderId: freshOrderId,
      productId,
      productTitle: `Expire Product ${suffix}`,
      quantity: 1,
      unitPrice: 50_000,
      lineTotal: 50_000,
    });

    const runtime = createWorkerRuntime({
      config,
      logger,
      db,
      pool,
      pollOutboxBatch: false,
    });

    try {
      await runtime.start();
      // Calling scheduler registration repeatedly stays idempotent
      await registerMaintenanceSchedulers(runtime.queues.maintenanceQueue);
      const schedulers =
        await runtime.queues.maintenanceQueue.getJobSchedulers();
      const matching = schedulers.filter(
        (item) => item.key === EXPIRE_PENDING_ORDERS_SCHEDULER_ID,
      );
      expect(matching).toHaveLength(1);

      await runtime.queues.maintenanceQueue.add("expire-pending-orders", {
        triggeredAt: new Date().toISOString(),
      });

      const deadline = Date.now() + 8_000;
      let staleRow:
        | { status: string; paymentStatus: string; expiredAt: Date | null }
        | undefined;
      while (Date.now() < deadline) {
        const [row] = await db
          .select({
            status: orders.status,
            paymentStatus: orders.paymentStatus,
            expiredAt: orders.expiredAt,
          })
          .from(orders)
          .where(eq(orders.id, staleOrderId));
        staleRow = row;
        if (row?.status === "expired") {
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }

      expect(staleRow?.status).toBe("expired");
      expect(staleRow?.paymentStatus).toBe("expired");
      expect(staleRow?.expiredAt).not.toBeNull();

      const [paidRow] = await db
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, paidOrderId));
      expect(paidRow?.status).toBe("paid");

      const [freshRow] = await db
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, freshOrderId));
      expect(freshRow?.status).toBe("pending");

      const [restoredProduct] = await db
        .select({ quantity: products.quantity, sold: products.sold })
        .from(products)
        .where(eq(products.id, productId));
      expect(restoredProduct?.quantity).toBe(12);
      expect(restoredProduct?.sold).toBe(3);

      const outboxEvents = await db
        .select()
        .from(outbox)
        .where(and(eq(outbox.topic, "email.order_cancelled")));
      const staleOutbox = outboxEvents.filter(
        (evt) => evt.payload?.order_id === staleOrderId,
      );
      expect(staleOutbox).toHaveLength(1);
      expect(staleOutbox[0]?.payload?.reason).toBe("expired_unpaid");

      // Re-running is 100% idempotent
      const secondRun = await expirePendingOrders(db, { olderThanHours: 24 });
      expect(secondRun.expiredCount).toBe(0);

      const [productAfterSecondRun] = await db
        .select({ quantity: products.quantity, sold: products.sold })
        .from(products)
        .where(eq(products.id, productId));
      expect(productAfterSecondRun?.quantity).toBe(12);
      expect(productAfterSecondRun?.sold).toBe(3);
    } finally {
      await runtime.queues.emailQueue
        .obliterate({ force: true })
        .catch(() => {});
      await runtime.queues.maintenanceQueue
        .obliterate({ force: true })
        .catch(() => {});
      await runtime.stop();

      // Clean up test rows in FK order
      const outboxRows = await db.select().from(outbox);
      for (const row of outboxRows) {
        if (
          row.payload?.order_id === staleOrderId ||
          row.payload?.order_id === paidOrderId ||
          row.payload?.order_id === freshOrderId
        ) {
          await db.delete(outbox).where(eq(outbox.id, row.id));
        }
      }
      await db.delete(orders).where(eq(orders.userId, userId));
      await db.delete(products).where(eq(products.id, productId));
      await db.delete(categories).where(eq(categories.id, categoryId));
      await db.delete(users).where(eq(users.id, userId));
      await pool.end();
    }
  });
});
