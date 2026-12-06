import { eq } from "drizzle-orm";
import type { Database } from "../db";
import { isDuplicateKeyError } from "../db/errors";
import { processedEvents } from "../db/schema/async";
import { orders } from "../db/schema/commerce";
import { UnprocessableError, ValidationAppError } from "../errors/app-error";
import type {
  MemoryOrderRepository,
  OrderRecord,
  OrderStatus,
  PaymentStatus,
} from "./order-repository";
import {
  insertOutboxEvent,
  type MemoryOutboxStore,
  type OutboxEventInput,
} from "./outbox";
import type {
  VerifiedStripeEvent,
  WebhookEventProcessor,
} from "./stripe-webhook";

const REFUNDABLE_STATUSES = new Set<OrderStatus>([
  "paid",
  "processing",
  "shipped",
  "delivered",
]);

function readString(obj: Record<string, unknown>, key: string): string | null {
  const value = obj[key];
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return null;
}

function readMetadata(
  obj: Record<string, unknown>,
): Record<string, unknown> | null {
  const meta = obj.metadata;
  if (typeof meta === "object" && meta !== null) {
    return meta as Record<string, unknown>;
  }
  return null;
}

function readOrderIdFromMetadata(obj: Record<string, unknown>): number | null {
  const meta = readMetadata(obj);
  const raw = meta?.order_id;
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) {
    return raw;
  }
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const parsed = Number(raw.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function readPaymentIntentId(obj: Record<string, unknown>): string | null {
  const pi = obj.payment_intent;
  if (typeof pi === "string" && pi.trim().length > 0) {
    return pi.trim();
  }
  if (typeof pi === "object" && pi !== null && "id" in pi) {
    const nestedId = (pi as { id?: unknown }).id;
    if (typeof nestedId === "string" && nestedId.trim().length > 0) {
      return nestedId.trim();
    }
  }
  return null;
}

function assertExpectedCurrencyAndAmount(params: {
  currency: unknown;
  amountSubunits: unknown;
  order: Pick<OrderRecord, "id" | "total">;
}): void {
  if (
    typeof params.currency === "string" &&
    params.currency.trim().toLowerCase() !== "idr"
  ) {
    throw new ValidationAppError("Webhook currency mismatch", {
      details: [
        {
          path: "data.object.currency",
          message: "Expected 'idr' currency matching stored order",
        },
      ],
    });
  }

  if (typeof params.amountSubunits === "number") {
    const expectedSubunits = params.order.total * 100;
    if (params.amountSubunits !== expectedSubunits) {
      throw new ValidationAppError("Webhook amount mismatch", {
        details: [
          {
            path: "data.object.amount",
            message: `Amount ${params.amountSubunits} does not match order ${params.order.id}`,
          },
        ],
      });
    }
  }
}

interface WebhookOrderMutation {
  status?: OrderStatus;
  paymentStatus?: PaymentStatus;
  paidAt?: Date | null;
  stripePaymentIntentId?: string | null;
}

function buildWebhookOutboxEvent(
  event: VerifiedStripeEvent,
  order: OrderRecord,
  mutation: WebhookOrderMutation,
): OutboxEventInput | null {
  if (mutation.status === "paid") {
    return {
      topic: "email.order_paid",
      payload: {
        order_id: order.id,
        user_id: order.userId,
        total: order.total,
        stripe_event_id: event.id,
      },
    };
  }

  if (mutation.paymentStatus === "failed" && order.paymentStatus !== "failed") {
    return {
      topic: "email.payment_failed",
      payload: {
        order_id: order.id,
        user_id: order.userId,
        total: order.total,
        stripe_event_id: event.id,
      },
    };
  }

  if (mutation.status === "refunded") {
    return {
      topic: "email.order_refunded",
      payload: {
        order_id: order.id,
        user_id: order.userId,
        total: order.total,
        stripe_event_id: event.id,
      },
    };
  }

  return null;
}

function computeOrderMutationForEvent(
  event: VerifiedStripeEvent,
  order: OrderRecord,
): WebhookOrderMutation | null {
  const obj = event.dataObject;

  switch (event.type) {
    case "checkout.session.completed": {
      assertExpectedCurrencyAndAmount({
        currency: obj.currency,
        amountSubunits: obj.amount_total,
        order,
      });

      const sessionPayStatus = readString(obj, "payment_status");
      if (sessionPayStatus !== "paid") {
        return null;
      }

      const paymentIntentId =
        readPaymentIntentId(obj) ?? order.stripePaymentIntentId;
      if (order.status === "pending") {
        return {
          status: "paid",
          paymentStatus: "paid",
          paidAt: order.paidAt ?? new Date(),
          stripePaymentIntentId: paymentIntentId,
        };
      }
      if (paymentIntentId !== order.stripePaymentIntentId) {
        return { stripePaymentIntentId: paymentIntentId };
      }
      return null;
    }

    case "payment_intent.succeeded": {
      const piId = readString(obj, "id") ?? order.stripePaymentIntentId;
      const amount =
        typeof obj.amount_received === "number"
          ? obj.amount_received
          : obj.amount;
      assertExpectedCurrencyAndAmount({
        currency: obj.currency,
        amountSubunits: amount,
        order,
      });

      if (order.status === "pending") {
        return {
          status: "paid",
          paymentStatus: "paid",
          paidAt: order.paidAt ?? new Date(),
          stripePaymentIntentId: piId,
        };
      }
      if (piId !== order.stripePaymentIntentId) {
        return { stripePaymentIntentId: piId };
      }
      return null;
    }

    case "payment_intent.payment_failed": {
      const piId = readString(obj, "id") ?? order.stripePaymentIntentId;
      if (order.status === "pending") {
        return {
          paymentStatus: "failed",
          stripePaymentIntentId: piId,
        };
      }
      return null;
    }

    case "charge.refunded": {
      assertExpectedCurrencyAndAmount({
        currency: obj.currency,
        amountSubunits: undefined,
        order,
      });

      if (order.status === "refunded") {
        return null;
      }
      if (!REFUNDABLE_STATUSES.has(order.status)) {
        throw new UnprocessableError(
          `Cannot refund order in '${order.status}' status`,
        );
      }

      return {
        status: "refunded",
        paymentStatus: "refunded",
      };
    }

    default:
      return null;
  }
}

export class MySqlWebhookEventProcessor implements WebhookEventProcessor {
  constructor(private readonly db: Database) {}

  private async lockTargetOrder(
    tx: Pick<Database, "select">,
    event: VerifiedStripeEvent,
  ): Promise<OrderRecord | null> {
    const obj = event.dataObject;
    let row: typeof orders.$inferSelect | undefined;

    if (event.type === "checkout.session.completed") {
      const sessionId = readString(obj, "id");
      if (sessionId) {
        [row] = await tx
          .select()
          .from(orders)
          .where(eq(orders.stripeSessionId, sessionId))
          .limit(1)
          .for("update");
      }
    }

    if (
      !row &&
      (event.type === "payment_intent.succeeded" ||
        event.type === "payment_intent.payment_failed")
    ) {
      const piId = readString(obj, "id");
      if (piId) {
        [row] = await tx
          .select()
          .from(orders)
          .where(eq(orders.stripePaymentIntentId, piId))
          .limit(1)
          .for("update");
      }
    }

    if (!row && event.type === "charge.refunded") {
      const piId = readPaymentIntentId(obj);
      if (piId) {
        [row] = await tx
          .select()
          .from(orders)
          .where(eq(orders.stripePaymentIntentId, piId))
          .limit(1)
          .for("update");
      }
    }

    if (!row) {
      const metadataOrderId = readOrderIdFromMetadata(obj);
      if (metadataOrderId !== null) {
        [row] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, metadataOrderId))
          .limit(1)
          .for("update");
      }
    }

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      userId: row.userId,
      status: row.status,
      paymentStatus: row.paymentStatus,
      subtotal: row.subtotal,
      discount: row.discount,
      tax: row.tax,
      shippingPrice: row.shippingPrice,
      total: row.total,
      shippingAddress: row.shippingAddress,
      couponId: row.couponId,
      idempotencyKey: row.idempotencyKey,
      idempotencyPayloadHash: row.idempotencyPayloadHash,
      stripeSessionId: row.stripeSessionId,
      stripePaymentIntentId: row.stripePaymentIntentId,
      items: [],
      createdAt: row.createdAt,
      paidAt: row.paidAt,
      cancelledAt: row.cancelledAt,
      expiredAt: row.expiredAt,
      deliveredAt: row.deliveredAt,
    };
  }

  async processStripeEvent(
    event: VerifiedStripeEvent,
  ): Promise<{ duplicate: boolean; touchedProductIds?: number[] }> {
    return this.db.transaction(async (tx) => {
      try {
        await tx.insert(processedEvents).values({
          eventId: event.id,
          type: event.type,
        });
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          return { duplicate: true };
        }
        throw error;
      }

      const targetOrder = await this.lockTargetOrder(tx, event);
      if (!targetOrder) {
        return { duplicate: false };
      }

      const mutation = computeOrderMutationForEvent(event, targetOrder);
      if (!mutation) {
        return { duplicate: false };
      }

      await tx
        .update(orders)
        .set({
          ...(mutation.status !== undefined ? { status: mutation.status } : {}),
          ...(mutation.paymentStatus !== undefined
            ? { paymentStatus: mutation.paymentStatus }
            : {}),
          ...(mutation.paidAt !== undefined ? { paidAt: mutation.paidAt } : {}),
          ...(mutation.stripePaymentIntentId !== undefined
            ? { stripePaymentIntentId: mutation.stripePaymentIntentId }
            : {}),
        })
        .where(eq(orders.id, targetOrder.id));

      const outboxEvent = buildWebhookOutboxEvent(event, targetOrder, mutation);
      if (outboxEvent) {
        await insertOutboxEvent(tx, outboxEvent);
      }

      return { duplicate: false };
    });
  }
}

/**
 * In-memory WebhookEventProcessor sharing state with MemoryOrderRepository for unit tests.
 */
export class MemoryWebhookEventProcessor implements WebhookEventProcessor {
  private readonly processedEventIds = new Set<string>();

  constructor(
    private readonly orders: MemoryOrderRepository,
    private readonly outbox?: MemoryOutboxStore,
  ) {}

  async processStripeEvent(
    event: VerifiedStripeEvent,
  ): Promise<{ duplicate: boolean; touchedProductIds?: number[] }> {
    if (this.processedEventIds.has(event.id)) {
      return { duplicate: true };
    }

    const obj = event.dataObject;
    let targetOrder: OrderRecord | null = null;

    if (event.type === "checkout.session.completed") {
      const sessionId = readString(obj, "id");
      if (sessionId) {
        targetOrder = this.orders.findByStripeSessionId(sessionId);
      }
    }

    if (
      !targetOrder &&
      (event.type === "payment_intent.succeeded" ||
        event.type === "payment_intent.payment_failed")
    ) {
      const piId = readString(obj, "id");
      if (piId) {
        targetOrder = this.orders.findByPaymentIntentId(piId);
      }
    }

    if (!targetOrder && event.type === "charge.refunded") {
      const piId = readPaymentIntentId(obj);
      if (piId) {
        targetOrder = this.orders.findByPaymentIntentId(piId);
      }
    }

    if (!targetOrder) {
      const metadataOrderId = readOrderIdFromMetadata(obj);
      if (metadataOrderId !== null) {
        targetOrder = this.orders.findByIdInternal(metadataOrderId);
      }
    }

    if (targetOrder) {
      const mutation = computeOrderMutationForEvent(event, targetOrder);
      if (mutation) {
        this.orders.updateFromWebhook(targetOrder.id, mutation);
        const outboxEvent = buildWebhookOutboxEvent(
          event,
          targetOrder,
          mutation,
        );
        if (outboxEvent) {
          this.outbox?.record(outboxEvent);
        }
      }
    }

    // Add to processed set only after validation succeeds so failures roll back atomically.
    this.processedEventIds.add(event.id);
    return { duplicate: false };
  }
}
