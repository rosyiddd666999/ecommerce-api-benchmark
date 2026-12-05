import { describe, expect, it } from "bun:test";
import { getTableName } from "drizzle-orm";
import * as schema from "../../src/db/schema";

describe("Drizzle schema contract", () => {
  it("exports all 13 canonical tables", () => {
    const tableNames = [
      getTableName(schema.users),
      getTableName(schema.refreshTokens),
      getTableName(schema.categories),
      getTableName(schema.products),
      getTableName(schema.carts),
      getTableName(schema.cartItems),
      getTableName(schema.coupons),
      getTableName(schema.couponRedemptions),
      getTableName(schema.orders),
      getTableName(schema.orderItems),
      getTableName(schema.reviews),
      getTableName(schema.processedEvents),
      getTableName(schema.outbox),
    ];

    expect(tableNames).toEqual([
      "users",
      "refresh_tokens",
      "categories",
      "products",
      "carts",
      "cart_items",
      "coupons",
      "coupon_redemptions",
      "orders",
      "order_items",
      "reviews",
      "processed_events",
      "outbox",
    ]);
  });
});
