import type { Database } from "../db";
import { outbox } from "../db/schema/async";

export type OutboxTopic =
  | "email.order_created"
  | "email.order_paid"
  | "email.payment_failed"
  | "email.order_cancelled"
  | "email.order_refunded";

export interface OutboxEventInput {
  topic: OutboxTopic;
  payload: Record<string, unknown>;
}

export interface MemoryOutboxRecord {
  id: number;
  topic: OutboxTopic;
  payload: Record<string, unknown>;
  status: "pending" | "processing" | "sent" | "failed";
  attempts: number;
  createdAt: Date;
}

/**
 * Insert an outbox message inside the caller's active MySQL transaction.
 */
export async function insertOutboxEvent(
  tx: Pick<Database, "insert">,
  event: OutboxEventInput,
): Promise<void> {
  await tx.insert(outbox).values({
    topic: event.topic,
    payload: event.payload,
    status: "pending",
    attempts: 0,
  });
}

/**
 * In-memory outbox store capturing transactional email events during unit tests.
 */
export class MemoryOutboxStore {
  private nextId = 1;
  private readonly rows: MemoryOutboxRecord[] = [];

  record(event: OutboxEventInput): MemoryOutboxRecord {
    const row: MemoryOutboxRecord = {
      id: this.nextId++,
      topic: event.topic,
      payload: event.payload,
      status: "pending",
      attempts: 0,
      createdAt: new Date(),
    };
    this.rows.push(row);
    return row;
  }

  listAll(): MemoryOutboxRecord[] {
    return [...this.rows];
  }
}
