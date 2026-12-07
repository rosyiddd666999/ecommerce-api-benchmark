import { eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../db";
import { products } from "../db/schema/catalog";
import { orderItems } from "../db/schema/commerce";

/**
 * Restore inventory and decrement sold counters for all items on an order
 * inside an active MySQL transaction, locking product rows in ascending ID order.
 */
export async function restoreOrderStockTx(
  tx: Pick<Database, "select" | "update">,
  orderId: number,
): Promise<number[]> {
  const items = await tx
    .select({
      productId: orderItems.productId,
      quantity: orderItems.quantity,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId));

  const qtyByProductId = new Map<number, number>();
  for (const item of items) {
    if (item.productId !== null) {
      qtyByProductId.set(
        item.productId,
        (qtyByProductId.get(item.productId) ?? 0) + item.quantity,
      );
    }
  }

  const sortedProductIds = Array.from(qtyByProductId.keys()).sort(
    (a, b) => a - b,
  );

  if (sortedProductIds.length > 0) {
    await tx
      .select({ id: products.id })
      .from(products)
      .where(inArray(products.id, sortedProductIds))
      .orderBy(products.id)
      .for("update");

    for (const productId of sortedProductIds) {
      const restoreQty = qtyByProductId.get(productId) ?? 0;
      await tx
        .update(products)
        .set({
          quantity: sql`${products.quantity} + ${restoreQty}`,
          sold: sql`GREATEST(0, CAST(${products.sold} AS SIGNED) - ${restoreQty})`,
        })
        .where(eq(products.id, productId));
    }
  }

  return sortedProductIds;
}
