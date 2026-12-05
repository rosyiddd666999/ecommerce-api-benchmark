import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  datetime,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  text,
  tinyint,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";
import { users } from "./auth";
import { products } from "./catalog";

export interface ShippingAddress {
  recipient: string;
  phone: string;
  street: string;
  city: string;
  postal_code: string;
  country: string;
}

export const carts = mysqlTable(
  "carts",
  {
    id: bigint("id", { mode: "number", unsigned: true })
      .autoincrement()
      .primaryKey(),
    userId: bigint("user_id", { mode: "number", unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: datetime("created_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex("uq_carts_user_id").on(t.userId)],
);

export const cartItems = mysqlTable(
  "cart_items",
  {
    id: bigint("id", { mode: "number", unsigned: true })
      .autoincrement()
      .primaryKey(),
    cartId: bigint("cart_id", { mode: "number", unsigned: true })
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    productId: bigint("product_id", { mode: "number", unsigned: true })
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    quantity: int("quantity", { unsigned: true }).notNull().default(1),
    // Empty string avoids MySQL treating NULLs as distinct in unique indexes.
    color: varchar("color", { length: 50 }).notNull().default(""),
    createdAt: datetime("created_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("uq_cart_items_cart_product_color").on(
      t.cartId,
      t.productId,
      t.color,
    ),
    index("idx_cart_items_product_id").on(t.productId),
  ],
);

export const coupons = mysqlTable(
  "coupons",
  {
    id: bigint("id", { mode: "number", unsigned: true })
      .autoincrement()
      .primaryKey(),
    code: varchar("code", { length: 50 }).notNull(),
    type: mysqlEnum("type", ["percent", "fixed"]).notNull(),
    value: bigint("value", { mode: "number" }).notNull(),
    minPurchase: bigint("min_purchase", { mode: "number" })
      .notNull()
      .default(0),
    maxDiscount: bigint("max_discount", { mode: "number" }),
    quota: int("quota", { unsigned: true }),
    perUserLimit: int("per_user_limit", { unsigned: true })
      .notNull()
      .default(1),
    startsAt: datetime("starts_at", { fsp: 3 }).notNull(),
    expiresAt: datetime("expires_at", { fsp: 3 }).notNull(),
    active: boolean("active").notNull().default(true),
    createdBy: bigint("created_by", {
      mode: "number",
      unsigned: true,
    }).references(() => users.id, { onDelete: "set null" }),
    createdAt: datetime("created_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("uq_coupons_code").on(t.code),
    index("idx_coupons_active_dates").on(t.active, t.startsAt, t.expiresAt),
  ],
);

export const orders = mysqlTable(
  "orders",
  {
    id: bigint("id", { mode: "number", unsigned: true })
      .autoincrement()
      .primaryKey(),
    userId: bigint("user_id", { mode: "number", unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    status: mysqlEnum("status", [
      "pending",
      "paid",
      "processing",
      "shipped",
      "delivered",
      "cancelled",
      "expired",
      "refunded",
    ])
      .notNull()
      .default("pending"),
    paymentStatus: mysqlEnum("payment_status", [
      "pending",
      "paid",
      "failed",
      "expired",
      "refunded",
    ])
      .notNull()
      .default("pending"),
    subtotal: bigint("subtotal", { mode: "number" }).notNull(),
    discount: bigint("discount", { mode: "number" }).notNull().default(0),
    tax: bigint("tax", { mode: "number" }).notNull().default(0),
    shippingPrice: bigint("shipping_price", { mode: "number" })
      .notNull()
      .default(0),
    total: bigint("total", { mode: "number" }).notNull(),
    shippingAddress: json("shipping_address")
      .$type<ShippingAddress>()
      .notNull(),
    couponId: bigint("coupon_id", {
      mode: "number",
      unsigned: true,
    }).references(() => coupons.id, { onDelete: "set null" }),
    idempotencyKey: varchar("idempotency_key", { length: 100 }),
    idempotencyPayloadHash: char("idempotency_payload_hash", { length: 64 }),
    stripeSessionId: varchar("stripe_session_id", { length: 255 }),
    stripePaymentIntentId: varchar("stripe_payment_intent_id", { length: 255 }),
    paidAt: datetime("paid_at", { fsp: 3 }),
    cancelledAt: datetime("cancelled_at", { fsp: 3 }),
    expiredAt: datetime("expired_at", { fsp: 3 }),
    deliveredAt: datetime("delivered_at", { fsp: 3 }),
    createdAt: datetime("created_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("uq_orders_user_idempotency").on(t.userId, t.idempotencyKey),
    uniqueIndex("uq_orders_stripe_session").on(t.stripeSessionId),
    index("idx_orders_user_created").on(t.userId, t.createdAt),
    index("idx_orders_status_created").on(t.status, t.createdAt),
  ],
);

export const couponRedemptions = mysqlTable(
  "coupon_redemptions",
  {
    id: bigint("id", { mode: "number", unsigned: true })
      .autoincrement()
      .primaryKey(),
    couponId: bigint("coupon_id", { mode: "number", unsigned: true })
      .notNull()
      .references(() => coupons.id, { onDelete: "restrict" }),
    userId: bigint("user_id", { mode: "number", unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    orderId: bigint("order_id", { mode: "number", unsigned: true })
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    discount: bigint("discount", { mode: "number" }).notNull(),
    createdAt: datetime("created_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    uniqueIndex("uq_coupon_redemptions_order_id").on(t.orderId),
    index("idx_coupon_redemptions_coupon_user").on(t.couponId, t.userId),
  ],
);

export const orderItems = mysqlTable(
  "order_items",
  {
    id: bigint("id", { mode: "number", unsigned: true })
      .autoincrement()
      .primaryKey(),
    orderId: bigint("order_id", { mode: "number", unsigned: true })
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    productId: bigint("product_id", {
      mode: "number",
      unsigned: true,
    }).references(() => products.id, { onDelete: "set null" }),
    productTitle: varchar("product_title", { length: 200 }).notNull(),
    quantity: int("quantity", { unsigned: true }).notNull(),
    color: varchar("color", { length: 50 }),
    unitPrice: bigint("unit_price", { mode: "number" }).notNull(),
    lineTotal: bigint("line_total", { mode: "number" }).notNull(),
    createdAt: datetime("created_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    index("idx_order_items_order_id").on(t.orderId),
    index("idx_order_items_product_id").on(t.productId),
  ],
);

export const reviews = mysqlTable(
  "reviews",
  {
    id: bigint("id", { mode: "number", unsigned: true })
      .autoincrement()
      .primaryKey(),
    productId: bigint("product_id", { mode: "number", unsigned: true })
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    userId: bigint("user_id", { mode: "number", unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    orderItemId: bigint("order_item_id", { mode: "number", unsigned: true })
      .notNull()
      .references(() => orderItems.id, { onDelete: "cascade" }),
    rating: tinyint("rating", { unsigned: true }).notNull(),
    comment: text("comment"),
    createdAt: datetime("created_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("uq_reviews_order_item_id").on(t.orderItemId),
    index("idx_reviews_product_created").on(t.productId, t.createdAt),
    index("idx_reviews_user_id").on(t.userId),
    check(
      "chk_reviews_rating_range",
      sql`${t.rating} >= 1 AND ${t.rating} <= 5`,
    ),
  ],
);
