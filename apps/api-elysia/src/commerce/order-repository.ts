import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import type { UserRole } from "../auth/jwt";
import {
  buildPaginationMeta,
  type MemoryProductRepository,
  type PaginationMeta,
} from "../catalog/product-repository";
import type { Database } from "../db";
import { isDuplicateKeyError } from "../db/errors";
import { users } from "../db/schema/auth";
import { products } from "../db/schema/catalog";
import {
  cartItems,
  carts,
  couponRedemptions,
  coupons,
  orderItems,
  orders,
  type ShippingAddress,
} from "../db/schema/commerce";
import {
  CouponInvalidError,
  IdempotencyConflictError,
  InsufficientStockError,
  NotFoundAppError,
  UnprocessableError,
  ValidationAppError,
} from "../errors/app-error";
import type { UserRepository } from "../users/repository";
import type { MemoryCartRepository } from "./cart-repository";
import {
  evaluateCouponForSubtotal,
  type MemoryCouponRepository,
  normalizeCouponCode,
} from "./coupon-repository";
import { insertOutboxEvent, type MemoryOutboxStore } from "./outbox";

export type OrderStatus =
  | "pending"
  | "paid"
  | "processing"
  | "shipped"
  | "delivered"
  | "cancelled"
  | "expired"
  | "refunded";

export type PaymentStatus =
  | "pending"
  | "paid"
  | "failed"
  | "expired"
  | "refunded";

export interface CheckoutItemInput {
  productId: number;
  quantity: number;
  color?: string | null;
}

export interface CheckoutOrderInput {
  userId: number;
  items?: CheckoutItemInput[];
  shippingAddress?: ShippingAddress;
  couponCode?: string | null;
  shippingFlatIdr: number;
  idempotencyKey: string;
  idempotencyPayloadHash: string;
}

export interface OrderItemRecord {
  id: number;
  productId: number | null;
  productTitle: string;
  quantity: number;
  color: string | null;
  unitPrice: number;
  lineTotal: number;
}

export interface OrderRecord {
  id: number;
  userId: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  subtotal: number;
  discount: number;
  tax: number;
  shippingPrice: number;
  total: number;
  shippingAddress: ShippingAddress;
  couponId: number | null;
  idempotencyKey: string | null;
  idempotencyPayloadHash: string | null;
  stripeSessionId: string | null;
  stripePaymentIntentId: string | null;
  items: OrderItemRecord[];
  createdAt: Date;
  paidAt: Date | null;
  cancelledAt: Date | null;
  expiredAt: Date | null;
  deliveredAt: Date | null;
}

export interface PublicOrderItem {
  id: number;
  product_id: number | null;
  product_title: string;
  quantity: number;
  color: string | null;
  unit_price: number;
  line_total: number;
}

export interface PublicOrder {
  id: number;
  user_id: number;
  status: OrderStatus;
  payment_status: PaymentStatus;
  subtotal: number;
  discount: number;
  tax: number;
  shipping_price: number;
  total: number;
  shipping_address: ShippingAddress;
  items: PublicOrderItem[];
  created_at: string;
  paid_at: string | null;
}

export interface PaymentCheckoutMetadata {
  provider: "mock" | "stripe";
  checkout_url: string;
  session_id: string;
}

export interface PublicCheckoutOrder {
  id: number;
  status: OrderStatus;
  payment_status: PaymentStatus;
  subtotal: number;
  discount: number;
  tax: number;
  shipping_price: number;
  total: number;
  payment: PaymentCheckoutMetadata;
}

export interface OrderListQuery {
  page: number;
  limit: number;
}

export interface OrderCheckoutResult {
  order: OrderRecord;
  touchedProductIds: number[];
  replayed: boolean;
}

export const ALLOWED_ADMIN_STATUS_TRANSITIONS: Partial<
  Record<OrderStatus, OrderStatus>
> = {
  paid: "processing",
  processing: "shipped",
  shipped: "delivered",
};

export interface OrderMutationResult {
  order: OrderRecord;
  touchedProductIds: number[];
}

export interface OrderRepository {
  checkout(input: CheckoutOrderInput): Promise<OrderCheckoutResult>;
  attachPaymentSession(orderId: number, sessionId: string): Promise<void>;
  compensateFailedPaymentInit(orderId: number): Promise<number[]>;
  cancelOrder(
    orderId: number,
    actor: { userId: number; role: UserRole },
  ): Promise<OrderMutationResult>;
  advanceStatus(orderId: number, nextStatus: OrderStatus): Promise<OrderRecord>;
  listByUser(
    userId: number,
    query: OrderListQuery,
  ): Promise<{ items: OrderRecord[]; total: number; meta: PaginationMeta }>;
  findByIdForViewer(
    orderId: number,
    viewer: { userId: number; role: UserRole },
  ): Promise<OrderRecord | null>;
}

export function toPublicOrder(order: OrderRecord): PublicOrder {
  return {
    id: order.id,
    user_id: order.userId,
    status: order.status,
    payment_status: order.paymentStatus,
    subtotal: order.subtotal,
    discount: order.discount,
    tax: order.tax,
    shipping_price: order.shippingPrice,
    total: order.total,
    shipping_address: order.shippingAddress,
    items: order.items.map((item) => ({
      id: item.id,
      product_id: item.productId,
      product_title: item.productTitle,
      quantity: item.quantity,
      color: item.color,
      unit_price: item.unitPrice,
      line_total: item.lineTotal,
    })),
    created_at: order.createdAt.toISOString(),
    paid_at: order.paidAt ? order.paidAt.toISOString() : null,
  };
}

export function computeCheckoutTax(subtotal: number, discount: number): number {
  return Math.round(Math.max(0, subtotal - discount) * 0.02);
}

function normalizeColor(rawColor: string | null | undefined): string | null {
  const trimmed = rawColor?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

function resolveShippingAddressOrThrow(
  explicit: ShippingAddress | undefined,
  userAddresses: Array<ShippingAddress & { is_default?: boolean }> | null,
): ShippingAddress {
  const candidate = explicit ?? userAddresses?.find((addr) => addr.is_default);
  if (!candidate) {
    throw new ValidationAppError("Request validation failed", {
      details: [
        {
          path: "body.shipping_address",
          message:
            "shipping_address is required when user has no default address",
        },
      ],
    });
  }

  return {
    recipient: candidate.recipient.trim(),
    phone: candidate.phone.trim(),
    street: candidate.street.trim(),
    city: candidate.city.trim(),
    postal_code: candidate.postal_code.trim(),
    country: candidate.country.trim().toUpperCase(),
  };
}

interface NormalizedLineRequest {
  productId: number;
  quantity: number;
  color: string | null;
}

function validateDirectLines(
  items: CheckoutItemInput[],
): NormalizedLineRequest[] {
  if (items.length === 0 || items.length > 50) {
    throw new ValidationAppError("Request validation failed", {
      details: [
        {
          path: "body.items",
          message: "items must contain between 1 and 50 lines",
        },
      ],
    });
  }

  return items.map((line, index) => {
    if (
      !Number.isSafeInteger(line.productId) ||
      line.productId < 1 ||
      !Number.isSafeInteger(line.quantity) ||
      line.quantity < 1 ||
      line.quantity > 100
    ) {
      throw new ValidationAppError("Request validation failed", {
        details: [
          {
            path: `body.items.${index}`,
            message: "Each item needs valid product_id and quantity 1..100",
          },
        ],
      });
    }

    return {
      productId: line.productId,
      quantity: line.quantity,
      color: normalizeColor(line.color),
    };
  });
}

function aggregateQuantityByProductId(
  lines: NormalizedLineRequest[],
): Map<number, number> {
  const totals = new Map<number, number>();
  for (const line of lines) {
    totals.set(
      line.productId,
      (totals.get(line.productId) ?? 0) + line.quantity,
    );
  }
  return totals;
}

export class MySqlOrderRepository implements OrderRepository {
  constructor(private readonly db: Database) {}

  private async hydrateOrders(
    orderRows: Array<typeof orders.$inferSelect>,
  ): Promise<OrderRecord[]> {
    if (orderRows.length === 0) {
      return [];
    }

    const orderIds = orderRows.map((row) => row.id);
    const itemRows = await this.db
      .select()
      .from(orderItems)
      .where(inArray(orderItems.orderId, orderIds));

    const itemsByOrderId = new Map<number, OrderItemRecord[]>();
    for (const row of itemRows) {
      const list = itemsByOrderId.get(row.orderId) ?? [];
      list.push({
        id: row.id,
        productId: row.productId,
        productTitle: row.productTitle,
        quantity: row.quantity,
        color: row.color,
        unitPrice: row.unitPrice,
        lineTotal: row.lineTotal,
      });
      itemsByOrderId.set(row.orderId, list);
    }

    return orderRows.map((row) => ({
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
      items: (itemsByOrderId.get(row.id) ?? []).sort((a, b) => a.id - b.id),
      createdAt: row.createdAt,
      paidAt: row.paidAt,
      cancelledAt: row.cancelledAt,
      expiredAt: row.expiredAt,
      deliveredAt: row.deliveredAt,
    }));
  }

  private async findByIdempotencyKey(
    userId: number,
    idempotencyKey: string,
  ): Promise<OrderRecord | null> {
    const [row] = await this.db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.userId, userId),
          eq(orders.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);

    if (!row) {
      return null;
    }

    const hydrated = await this.hydrateOrders([row]);
    return hydrated[0] ?? null;
  }

  async checkout(input: CheckoutOrderInput): Promise<OrderCheckoutResult> {
    const isDirectMode = input.items !== undefined;
    const directLines = isDirectMode
      ? validateDirectLines(input.items ?? [])
      : undefined;

    const existingOrder = await this.findByIdempotencyKey(
      input.userId,
      input.idempotencyKey,
    );
    if (existingOrder) {
      if (
        existingOrder.idempotencyPayloadHash !== input.idempotencyPayloadHash
      ) {
        throw new IdempotencyConflictError();
      }
      return {
        order: existingOrder,
        touchedProductIds: [],
        replayed: true,
      };
    }

    let result: {
      orderRow: typeof orders.$inferSelect;
      itemRows: Array<typeof orderItems.$inferSelect>;
      touchedProductIds: number[];
    };
    try {
      result = await this.db.transaction(async (tx) => {
        const [userRow] = await tx
          .select({ id: users.id, addresses: users.addresses })
          .from(users)
          .where(eq(users.id, input.userId))
          .limit(1);

        if (!userRow) {
          throw new NotFoundAppError("User not found");
        }

        const shippingAddress = resolveShippingAddressOrThrow(
          input.shippingAddress,
          userRow.addresses,
        );

        let resolvedLines: NormalizedLineRequest[];
        let cartIdToClear: number | null = null;

        if (directLines) {
          resolvedLines = directLines;
        } else {
          const [cartRow] = await tx
            .select({ id: carts.id })
            .from(carts)
            .where(eq(carts.userId, input.userId))
            .limit(1)
            .for("update");

          if (!cartRow) {
            throw new ValidationAppError("Request validation failed", {
              details: [{ path: "body.items", message: "Cart is empty" }],
            });
          }

          const storedCartItems = await tx
            .select({
              productId: cartItems.productId,
              quantity: cartItems.quantity,
              color: cartItems.color,
            })
            .from(cartItems)
            .where(eq(cartItems.cartId, cartRow.id))
            .for("update");

          if (storedCartItems.length === 0) {
            throw new ValidationAppError("Request validation failed", {
              details: [{ path: "body.items", message: "Cart is empty" }],
            });
          }
          if (storedCartItems.length > 50) {
            throw new ValidationAppError("Request validation failed", {
              details: [
                {
                  path: "body.items",
                  message: "Cart exceeds maximum 50 order lines",
                },
              ],
            });
          }

          for (const line of storedCartItems) {
            if (line.quantity < 1 || line.quantity > 100) {
              throw new ValidationAppError("Request validation failed", {
                details: [
                  {
                    path: "body.items",
                    message: "Order line quantity must be between 1 and 100",
                  },
                ],
              });
            }
          }

          cartIdToClear = cartRow.id;
          resolvedLines = storedCartItems.map((row) => ({
            productId: row.productId,
            quantity: row.quantity,
            color: normalizeColor(row.color),
          }));
        }

        const requestedByProduct = aggregateQuantityByProductId(resolvedLines);
        const sortedProductIds = Array.from(requestedByProduct.keys()).sort(
          (a, b) => a - b,
        );

        // Lock product rows in ascending ID order to avoid deadlocks under concurrency.
        const lockedProducts = await tx
          .select()
          .from(products)
          .where(inArray(products.id, sortedProductIds))
          .orderBy(products.id)
          .for("update");

        const productMap = new Map(lockedProducts.map((p) => [p.id, p]));
        for (const productId of sortedProductIds) {
          const product = productMap.get(productId);
          if (!product?.active) {
            throw new NotFoundAppError("Product not found");
          }
          const totalRequested = requestedByProduct.get(productId) ?? 0;
          if (totalRequested > product.quantity) {
            throw new InsufficientStockError(
              `Insufficient stock for product ${product.id}: requested ${totalRequested}, available ${product.quantity}`,
            );
          }
        }

        let subtotal = 0;
        const preparedOrderItems = resolvedLines.map((line, idx) => {
          const product = productMap.get(line.productId);
          if (!product) {
            throw new NotFoundAppError("Product not found");
          }

          const availableColors = product.colors ?? [];
          if (
            line.color !== null &&
            availableColors.length > 0 &&
            !availableColors.includes(line.color)
          ) {
            throw new ValidationAppError("Request validation failed", {
              details: [
                {
                  path: `body.items.${idx}.color`,
                  message: `Color '${line.color}' is not available for product ${product.id}`,
                },
              ],
            });
          }

          const unitPrice = product.priceAfterDiscount ?? product.price;
          const lineTotal = unitPrice * line.quantity;
          subtotal += lineTotal;

          return {
            productId: product.id,
            productTitle: product.title,
            quantity: line.quantity,
            color: line.color,
            unitPrice,
            lineTotal,
          };
        });

        let discount = 0;
        let appliedCouponId: number | null = null;
        const trimmedCoupon = input.couponCode?.trim() ?? "";

        if (trimmedCoupon.length > 0) {
          const normalizedCode = normalizeCouponCode(trimmedCoupon);
          const [couponRow] = await tx
            .select()
            .from(coupons)
            .where(eq(coupons.code, normalizedCode))
            .limit(1)
            .for("update");

          if (!couponRow) {
            throw new CouponInvalidError("Coupon code is invalid");
          }

          // Locking read bypasses REPEATABLE READ snapshot so concurrent checkouts see committed redemptions.
          const existingRedemptions = await tx
            .select({ userId: couponRedemptions.userId })
            .from(couponRedemptions)
            .where(eq(couponRedemptions.couponId, couponRow.id))
            .for("update");

          const totalRedemptions = existingRedemptions.length;
          let userRedemptions = 0;
          for (const redemption of existingRedemptions) {
            if (redemption.userId === input.userId) {
              userRedemptions++;
            }
          }

          const evaluated = evaluateCouponForSubtotal({
            coupon: couponRow,
            subtotal,
            counts: {
              totalRedemptions,
              userRedemptions,
            },
          });

          discount = evaluated.discount;
          appliedCouponId = evaluated.coupon.id;
        }

        const tax = computeCheckoutTax(subtotal, discount);
        const shippingPrice = input.shippingFlatIdr;
        const total = Math.max(0, subtotal - discount) + tax + shippingPrice;

        // Decrement product stock & increment sold counts atomically under FOR UPDATE locks.
        for (const productId of sortedProductIds) {
          const totalRequested = requestedByProduct.get(productId) ?? 0;
          await tx
            .update(products)
            .set({
              quantity: sql`${products.quantity} - ${totalRequested}`,
              sold: sql`${products.sold} + ${totalRequested}`,
            })
            .where(eq(products.id, productId));
        }

        const [orderInsert] = await tx.insert(orders).values({
          userId: input.userId,
          status: "pending",
          paymentStatus: "pending",
          subtotal,
          discount,
          tax,
          shippingPrice,
          total,
          shippingAddress,
          couponId: appliedCouponId,
          idempotencyKey: input.idempotencyKey,
          idempotencyPayloadHash: input.idempotencyPayloadHash,
        });
        const orderId = Number(orderInsert.insertId);

        await tx.insert(orderItems).values(
          preparedOrderItems.map((item) => ({
            orderId,
            productId: item.productId,
            productTitle: item.productTitle,
            quantity: item.quantity,
            color: item.color,
            unitPrice: item.unitPrice,
            lineTotal: item.lineTotal,
          })),
        );

        if (appliedCouponId !== null) {
          await tx.insert(couponRedemptions).values({
            couponId: appliedCouponId,
            userId: input.userId,
            orderId,
            discount,
          });
        }

        if (cartIdToClear !== null) {
          await tx.delete(cartItems).where(eq(cartItems.cartId, cartIdToClear));
        }

        await insertOutboxEvent(tx, {
          topic: "email.order_created",
          payload: {
            order_id: orderId,
            user_id: input.userId,
            subtotal,
            discount,
            tax,
            shipping_price: shippingPrice,
            total,
          },
        });

        const [insertedOrder] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, orderId))
          .limit(1);

        if (!insertedOrder) {
          throw new Error("Created order row could not be loaded");
        }

        const insertedItems = await tx
          .select()
          .from(orderItems)
          .where(eq(orderItems.orderId, orderId));

        return {
          orderRow: insertedOrder,
          itemRows: insertedItems,
          touchedProductIds: sortedProductIds,
        };
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        const racedOrder = await this.findByIdempotencyKey(
          input.userId,
          input.idempotencyKey,
        );
        if (racedOrder) {
          if (
            racedOrder.idempotencyPayloadHash !== input.idempotencyPayloadHash
          ) {
            throw new IdempotencyConflictError();
          }
          return {
            order: racedOrder,
            touchedProductIds: [],
            replayed: true,
          };
        }
      }
      throw error;
    }

    const hydrated: OrderRecord = {
      id: result.orderRow.id,
      userId: result.orderRow.userId,
      status: result.orderRow.status,
      paymentStatus: result.orderRow.paymentStatus,
      subtotal: result.orderRow.subtotal,
      discount: result.orderRow.discount,
      tax: result.orderRow.tax,
      shippingPrice: result.orderRow.shippingPrice,
      total: result.orderRow.total,
      shippingAddress: result.orderRow.shippingAddress,
      couponId: result.orderRow.couponId,
      idempotencyKey: result.orderRow.idempotencyKey,
      idempotencyPayloadHash: result.orderRow.idempotencyPayloadHash,
      stripeSessionId: result.orderRow.stripeSessionId,
      stripePaymentIntentId: result.orderRow.stripePaymentIntentId,
      items: result.itemRows
        .map((row) => ({
          id: row.id,
          productId: row.productId,
          productTitle: row.productTitle,
          quantity: row.quantity,
          color: row.color,
          unitPrice: row.unitPrice,
          lineTotal: row.lineTotal,
        }))
        .sort((a, b) => a.id - b.id),
      createdAt: result.orderRow.createdAt,
      paidAt: result.orderRow.paidAt,
      cancelledAt: result.orderRow.cancelledAt,
      expiredAt: result.orderRow.expiredAt,
      deliveredAt: result.orderRow.deliveredAt,
    };

    return {
      order: hydrated,
      touchedProductIds: result.touchedProductIds,
      replayed: false,
    };
  }

  async attachPaymentSession(
    orderId: number,
    sessionId: string,
  ): Promise<void> {
    await this.db
      .update(orders)
      .set({ stripeSessionId: sessionId })
      .where(eq(orders.id, orderId));
  }

  private async restoreOrderStockTx(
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

  async compensateFailedPaymentInit(orderId: number): Promise<number[]> {
    return this.db.transaction(async (tx) => {
      const [orderRow] = await tx
        .select({
          id: orders.id,
          userId: orders.userId,
          status: orders.status,
          total: orders.total,
        })
        .from(orders)
        .where(eq(orders.id, orderId))
        .limit(1)
        .for("update");

      if (orderRow?.status !== "pending") {
        return [];
      }

      const sortedProductIds = await this.restoreOrderStockTx(tx, orderId);

      await tx
        .update(orders)
        .set({
          status: "cancelled",
          paymentStatus: "failed",
          cancelledAt: new Date(),
        })
        .where(eq(orders.id, orderId));

      await insertOutboxEvent(tx, {
        topic: "email.order_cancelled",
        payload: {
          order_id: orderId,
          user_id: orderRow.userId,
          total: orderRow.total,
          reason: "payment_session_init_failed",
        },
      });

      return sortedProductIds;
    });
  }

  async cancelOrder(
    orderId: number,
    actor: { userId: number; role: UserRole },
  ): Promise<OrderMutationResult> {
    const touchedProductIds = await this.db.transaction(async (tx) => {
      const [orderRow] = await tx
        .select({
          id: orders.id,
          userId: orders.userId,
          status: orders.status,
          total: orders.total,
        })
        .from(orders)
        .where(eq(orders.id, orderId))
        .limit(1)
        .for("update");

      if (!orderRow) {
        throw new NotFoundAppError("Order not found");
      }

      if (actor.role !== "admin" && orderRow.userId !== actor.userId) {
        throw new NotFoundAppError("Order not found");
      }

      if (orderRow.status !== "pending") {
        throw new UnprocessableError(
          `Only pending orders can be cancelled (current status: '${orderRow.status}')`,
        );
      }

      const restoredProductIds = await this.restoreOrderStockTx(tx, orderId);

      await tx
        .update(orders)
        .set({
          status: "cancelled",
          cancelledAt: new Date(),
        })
        .where(eq(orders.id, orderId));

      await insertOutboxEvent(tx, {
        topic: "email.order_cancelled",
        payload: {
          order_id: orderId,
          user_id: orderRow.userId,
          total: orderRow.total,
          reason:
            actor.role === "admin" ? "admin_cancelled" : "customer_cancelled",
        },
      });

      return restoredProductIds;
    });

    const [updatedRow] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);
    if (!updatedRow) {
      throw new NotFoundAppError("Order not found");
    }

    const hydrated = await this.hydrateOrders([updatedRow]);
    const order = hydrated[0];
    if (!order) {
      throw new NotFoundAppError("Order not found");
    }

    return { order, touchedProductIds };
  }

  async advanceStatus(
    orderId: number,
    nextStatus: OrderStatus,
  ): Promise<OrderRecord> {
    await this.db.transaction(async (tx) => {
      const [orderRow] = await tx
        .select({
          id: orders.id,
          status: orders.status,
        })
        .from(orders)
        .where(eq(orders.id, orderId))
        .limit(1)
        .for("update");

      if (!orderRow) {
        throw new NotFoundAppError("Order not found");
      }

      const expectedNext = ALLOWED_ADMIN_STATUS_TRANSITIONS[orderRow.status];
      if (expectedNext !== nextStatus) {
        throw new UnprocessableError(
          `Cannot transition order from '${orderRow.status}' to '${nextStatus}'`,
        );
      }

      await tx
        .update(orders)
        .set({
          status: nextStatus,
          ...(nextStatus === "delivered" ? { deliveredAt: new Date() } : {}),
        })
        .where(eq(orders.id, orderId));
    });

    const [updatedRow] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);
    if (!updatedRow) {
      throw new NotFoundAppError("Order not found");
    }

    const hydrated = await this.hydrateOrders([updatedRow]);
    const order = hydrated[0];
    if (!order) {
      throw new NotFoundAppError("Order not found");
    }
    return order;
  }

  async listByUser(
    userId: number,
    query: OrderListQuery,
  ): Promise<{ items: OrderRecord[]; total: number; meta: PaginationMeta }> {
    const offset = (query.page - 1) * query.limit;
    const [countRow] = await this.db
      .select({ total: count() })
      .from(orders)
      .where(eq(orders.userId, userId));
    const total = Number(countRow?.total ?? 0);

    const rows = await this.db
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(query.limit)
      .offset(offset);

    return {
      items: await this.hydrateOrders(rows),
      total,
      meta: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async findByIdForViewer(
    orderId: number,
    viewer: { userId: number; role: UserRole },
  ): Promise<OrderRecord | null> {
    const [row] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!row) {
      return null;
    }

    if (viewer.role !== "admin" && row.userId !== viewer.userId) {
      return null;
    }

    const hydrated = await this.hydrateOrders([row]);
    return hydrated[0] ?? null;
  }
}

export interface MemoryOrderRepositoryDeps {
  users: UserRepository;
  products: MemoryProductRepository;
  carts: MemoryCartRepository;
  coupons: MemoryCouponRepository;
  outbox?: MemoryOutboxStore;
}

/**
 * In-memory OrderRepository for deterministic checkout and order read unit tests.
 */
export class MemoryOrderRepository implements OrderRepository {
  private nextOrderId = 1;
  private nextOrderItemId = 1;
  private readonly ordersById = new Map<number, OrderRecord>();
  private readonly orderIdByUserAndKey = new Map<string, number>();

  constructor(private readonly deps: MemoryOrderRepositoryDeps) {}

  async checkout(input: CheckoutOrderInput): Promise<OrderCheckoutResult> {
    const compositeKey = `${input.userId}:${input.idempotencyKey}`;
    const existingOrderId = this.orderIdByUserAndKey.get(compositeKey);
    if (existingOrderId !== undefined) {
      const existingOrder = this.ordersById.get(existingOrderId);
      if (existingOrder) {
        if (
          existingOrder.idempotencyPayloadHash !== input.idempotencyPayloadHash
        ) {
          throw new IdempotencyConflictError();
        }
        return {
          order: existingOrder,
          touchedProductIds: [],
          replayed: true,
        };
      }
    }

    const user = await this.deps.users.findById(input.userId);
    if (!user) {
      throw new NotFoundAppError("User not found");
    }

    const shippingAddress = resolveShippingAddressOrThrow(
      input.shippingAddress,
      user.addresses,
    );

    const isDirectMode = input.items !== undefined;
    let resolvedLines: NormalizedLineRequest[];

    if (isDirectMode) {
      resolvedLines = validateDirectLines(input.items ?? []);
    } else {
      const cart = await this.deps.carts.getCart(input.userId);
      if (cart.items.length === 0) {
        throw new ValidationAppError("Request validation failed", {
          details: [{ path: "body.items", message: "Cart is empty" }],
        });
      }
      if (cart.items.length > 50) {
        throw new ValidationAppError("Request validation failed", {
          details: [
            {
              path: "body.items",
              message: "Cart exceeds maximum 50 order lines",
            },
          ],
        });
      }

      for (const item of cart.items) {
        if (item.quantity < 1 || item.quantity > 100) {
          throw new ValidationAppError("Request validation failed", {
            details: [
              {
                path: "body.items",
                message: "Order line quantity must be between 1 and 100",
              },
            ],
          });
        }
      }

      resolvedLines = cart.items.map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
        color: normalizeColor(item.color),
      }));
    }

    const requestedByProduct = aggregateQuantityByProductId(resolvedLines);
    const sortedProductIds = Array.from(requestedByProduct.keys()).sort(
      (a, b) => a - b,
    );

    const productRecords = new Map<
      number,
      NonNullable<Awaited<ReturnType<MemoryProductRepository["findById"]>>>
    >();
    for (const productId of sortedProductIds) {
      const product = await this.deps.products.findById(productId);
      if (!product) {
        throw new NotFoundAppError("Product not found");
      }
      const totalRequested = requestedByProduct.get(productId) ?? 0;
      if (totalRequested > product.quantity) {
        throw new InsufficientStockError(
          `Insufficient stock for product ${product.id}: requested ${totalRequested}, available ${product.quantity}`,
        );
      }
      productRecords.set(productId, product);
    }

    let subtotal = 0;
    const preparedItems: OrderItemRecord[] = resolvedLines.map((line, idx) => {
      const product = productRecords.get(line.productId);
      if (!product) {
        throw new NotFoundAppError("Product not found");
      }

      if (
        line.color !== null &&
        product.colors.length > 0 &&
        !product.colors.includes(line.color)
      ) {
        throw new ValidationAppError("Request validation failed", {
          details: [
            {
              path: `body.items.${idx}.color`,
              message: `Color '${line.color}' is not available for product ${product.id}`,
            },
          ],
        });
      }

      const unitPrice = product.priceAfterDiscount ?? product.price;
      const lineTotal = unitPrice * line.quantity;
      subtotal += lineTotal;

      return {
        id: this.nextOrderItemId++,
        productId: product.id,
        productTitle: product.title,
        quantity: line.quantity,
        color: line.color,
        unitPrice,
        lineTotal,
      };
    });

    let discount = 0;
    let appliedCouponId: number | null = null;
    const trimmedCoupon = input.couponCode?.trim() ?? "";

    if (trimmedCoupon.length > 0) {
      const coupon = await this.deps.coupons.findByCode(trimmedCoupon);
      const counts = coupon
        ? await this.deps.coupons.countRedemptions(coupon.id, input.userId)
        : { totalRedemptions: 0, userRedemptions: 0 };

      const evaluated = evaluateCouponForSubtotal({
        coupon,
        subtotal,
        counts,
      });
      discount = evaluated.discount;
      appliedCouponId = evaluated.coupon.id;
    }

    const tax = computeCheckoutTax(subtotal, discount);
    const shippingPrice = input.shippingFlatIdr;
    const total = Math.max(0, subtotal - discount) + tax + shippingPrice;

    for (const productId of sortedProductIds) {
      const qty = requestedByProduct.get(productId) ?? 0;
      this.deps.products.adjustStockAndSold(productId, -qty, qty);
    }

    const orderId = this.nextOrderId++;
    const now = new Date();
    const record: OrderRecord = {
      id: orderId,
      userId: input.userId,
      status: "pending",
      paymentStatus: "pending",
      subtotal,
      discount,
      tax,
      shippingPrice,
      total,
      shippingAddress,
      couponId: appliedCouponId,
      idempotencyKey: input.idempotencyKey,
      idempotencyPayloadHash: input.idempotencyPayloadHash,
      stripeSessionId: null,
      stripePaymentIntentId: null,
      items: preparedItems,
      createdAt: now,
      paidAt: null,
      cancelledAt: null,
      expiredAt: null,
      deliveredAt: null,
    };

    this.ordersById.set(orderId, record);
    this.orderIdByUserAndKey.set(compositeKey, orderId);

    if (appliedCouponId !== null) {
      this.deps.coupons.recordRedemption({
        couponId: appliedCouponId,
        userId: input.userId,
        orderId,
        discount,
      });
    }

    if (!isDirectMode) {
      await this.deps.carts.clearCart(input.userId);
    }

    this.deps.outbox?.record({
      topic: "email.order_created",
      payload: {
        order_id: orderId,
        user_id: input.userId,
        subtotal,
        discount,
        tax,
        shipping_price: shippingPrice,
        total,
      },
    });

    return {
      order: record,
      touchedProductIds: sortedProductIds,
      replayed: false,
    };
  }

  async attachPaymentSession(
    orderId: number,
    sessionId: string,
  ): Promise<void> {
    const existing = this.ordersById.get(orderId);
    if (!existing) {
      return;
    }
    this.ordersById.set(orderId, {
      ...existing,
      stripeSessionId: sessionId,
    });
  }

  private restoreMemoryOrderStock(order: OrderRecord): number[] {
    const qtyByProductId = new Map<number, number>();
    for (const item of order.items) {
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
    for (const productId of sortedProductIds) {
      const restoreQty = qtyByProductId.get(productId) ?? 0;
      this.deps.products.adjustStockAndSold(productId, restoreQty, -restoreQty);
    }

    return sortedProductIds;
  }

  async compensateFailedPaymentInit(orderId: number): Promise<number[]> {
    const existing = this.ordersById.get(orderId);
    if (existing?.status !== "pending") {
      return [];
    }

    const sortedProductIds = this.restoreMemoryOrderStock(existing);

    this.ordersById.set(orderId, {
      ...existing,
      status: "cancelled",
      paymentStatus: "failed",
      cancelledAt: new Date(),
    });

    this.deps.outbox?.record({
      topic: "email.order_cancelled",
      payload: {
        order_id: orderId,
        user_id: existing.userId,
        total: existing.total,
        reason: "payment_session_init_failed",
      },
    });

    return sortedProductIds;
  }

  async cancelOrder(
    orderId: number,
    actor: { userId: number; role: UserRole },
  ): Promise<OrderMutationResult> {
    const existing = this.ordersById.get(orderId);
    if (!existing) {
      throw new NotFoundAppError("Order not found");
    }

    if (actor.role !== "admin" && existing.userId !== actor.userId) {
      throw new NotFoundAppError("Order not found");
    }

    if (existing.status !== "pending") {
      throw new UnprocessableError(
        `Only pending orders can be cancelled (current status: '${existing.status}')`,
      );
    }

    const touchedProductIds = this.restoreMemoryOrderStock(existing);
    const updated: OrderRecord = {
      ...existing,
      status: "cancelled",
      cancelledAt: new Date(),
    };
    this.ordersById.set(orderId, updated);

    this.deps.outbox?.record({
      topic: "email.order_cancelled",
      payload: {
        order_id: orderId,
        user_id: existing.userId,
        total: existing.total,
        reason:
          actor.role === "admin" ? "admin_cancelled" : "customer_cancelled",
      },
    });

    return { order: updated, touchedProductIds };
  }

  async advanceStatus(
    orderId: number,
    nextStatus: OrderStatus,
  ): Promise<OrderRecord> {
    const existing = this.ordersById.get(orderId);
    if (!existing) {
      throw new NotFoundAppError("Order not found");
    }

    const expectedNext = ALLOWED_ADMIN_STATUS_TRANSITIONS[existing.status];
    if (expectedNext !== nextStatus) {
      throw new UnprocessableError(
        `Cannot transition order from '${existing.status}' to '${nextStatus}'`,
      );
    }

    const updated: OrderRecord = {
      ...existing,
      status: nextStatus,
      ...(nextStatus === "delivered" ? { deliveredAt: new Date() } : {}),
    };
    this.ordersById.set(orderId, updated);
    return updated;
  }

  async listByUser(
    userId: number,
    query: OrderListQuery,
  ): Promise<{ items: OrderRecord[]; total: number; meta: PaginationMeta }> {
    const owned = Array.from(this.ordersById.values())
      .filter((order) => order.userId === userId)
      .sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id,
      );

    const offset = (query.page - 1) * query.limit;
    return {
      items: owned.slice(offset, offset + query.limit),
      total: owned.length,
      meta: buildPaginationMeta(query.page, query.limit, owned.length),
    };
  }

  findByIdInternal(orderId: number): OrderRecord | null {
    return this.ordersById.get(orderId) ?? null;
  }

  findOrderItemById(
    orderItemId: number,
  ): { order: OrderRecord; item: OrderItemRecord } | null {
    for (const order of this.ordersById.values()) {
      const item = order.items.find((entry) => entry.id === orderItemId);
      if (item) {
        return { order, item };
      }
    }
    return null;
  }

  findByStripeSessionId(sessionId: string): OrderRecord | null {
    for (const order of this.ordersById.values()) {
      if (order.stripeSessionId === sessionId) {
        return order;
      }
    }
    return null;
  }

  findByPaymentIntentId(paymentIntentId: string): OrderRecord | null {
    for (const order of this.ordersById.values()) {
      if (order.stripePaymentIntentId === paymentIntentId) {
        return order;
      }
    }
    return null;
  }

  updateFromWebhook(
    orderId: number,
    patch: Partial<
      Pick<
        OrderRecord,
        "status" | "paymentStatus" | "paidAt" | "stripePaymentIntentId"
      >
    >,
  ): void {
    const existing = this.ordersById.get(orderId);
    if (!existing) {
      return;
    }
    this.ordersById.set(orderId, {
      ...existing,
      ...patch,
    });
  }

  async findByIdForViewer(
    orderId: number,
    viewer: { userId: number; role: UserRole },
  ): Promise<OrderRecord | null> {
    const order = this.ordersById.get(orderId);
    if (!order) {
      return null;
    }

    if (viewer.role !== "admin" && order.userId !== viewer.userId) {
      return null;
    }

    return order;
  }
}
