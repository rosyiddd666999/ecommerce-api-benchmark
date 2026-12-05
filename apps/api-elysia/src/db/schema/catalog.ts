import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  datetime,
  decimal,
  index,
  int,
  json,
  mysqlTable,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";

export const categories = mysqlTable(
  "categories",
  {
    id: bigint("id", { mode: "number", unsigned: true })
      .autoincrement()
      .primaryKey(),
    name: varchar("name", { length: 100 }).notNull(),
    slug: varchar("slug", { length: 120 }).notNull(),
    imageKey: varchar("image_key", { length: 500 }),
    createdAt: datetime("created_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("uq_categories_name").on(t.name),
    uniqueIndex("uq_categories_slug").on(t.slug),
  ],
);

export const products = mysqlTable(
  "products",
  {
    id: bigint("id", { mode: "number", unsigned: true })
      .autoincrement()
      .primaryKey(),
    categoryId: bigint("category_id", { mode: "number", unsigned: true })
      .notNull()
      .references(() => categories.id, { onDelete: "restrict" }),
    title: varchar("title", { length: 200 }).notNull(),
    slug: varchar("slug", { length: 220 }).notNull(),
    description: text("description").notNull(),
    price: bigint("price", { mode: "number" }).notNull(),
    priceAfterDiscount: bigint("price_after_discount", { mode: "number" }),
    quantity: int("quantity", { unsigned: true }).notNull().default(0),
    sold: int("sold", { unsigned: true }).notNull().default(0),
    colors: json("colors").$type<string[]>(),
    imageCoverKey: varchar("image_cover_key", { length: 500 }),
    images: json("images").$type<string[]>(),
    ratingsAverage: decimal("ratings_average", {
      precision: 3,
      scale: 2,
      mode: "number",
    }),
    ratingsQuantity: int("ratings_quantity", { unsigned: true })
      .notNull()
      .default(0),
    active: boolean("active").notNull().default(true),
    createdAt: datetime("created_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("uq_products_slug").on(t.slug),
    index("idx_products_category_active_id").on(t.categoryId, t.active, t.id),
    index("idx_products_price").on(t.price),
    index("idx_products_active_created_at").on(t.active, t.createdAt),
    check("chk_products_quantity_non_negative", sql`${t.quantity} >= 0`),
  ],
);
