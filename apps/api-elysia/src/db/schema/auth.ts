import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  datetime,
  foreignKey,
  index,
  json,
  mysqlEnum,
  mysqlTable,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";

export interface UserAddress {
  recipient: string;
  phone: string;
  street: string;
  city: string;
  postal_code: string;
  country: string;
  is_default: boolean;
}

export const users = mysqlTable(
  "users",
  {
    id: bigint("id", { mode: "number", unsigned: true })
      .autoincrement()
      .primaryKey(),
    name: varchar("name", { length: 150 }).notNull(),
    email: varchar("email", { length: 200 }).notNull(),
    phone: varchar("phone", { length: 32 }),
    passwordHash: varchar("password_hash", { length: 255 }).notNull(),
    role: mysqlEnum("role", ["customer", "admin"])
      .notNull()
      .default("customer"),
    active: boolean("active").notNull().default(true),
    addresses: json("addresses").$type<UserAddress[]>(),
    passwordChangedAt: datetime("password_changed_at", { fsp: 3 }),
    createdAt: datetime("created_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("uq_users_email").on(t.email),
    index("idx_users_role_active").on(t.role, t.active),
  ],
);

export const refreshTokens = mysqlTable(
  "refresh_tokens",
  {
    id: bigint("id", { mode: "number", unsigned: true })
      .autoincrement()
      .primaryKey(),
    userId: bigint("user_id", { mode: "number", unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: char("session_id", { length: 36 }).notNull(),
    tokenHash: char("token_hash", { length: 64 }).notNull(),
    expiresAt: datetime("expires_at", { fsp: 3 }).notNull(),
    revokedAt: datetime("revoked_at", { fsp: 3 }),
    replacedById: bigint("replaced_by_id", { mode: "number", unsigned: true }),
    userAgent: varchar("user_agent", { length: 255 }),
    ip: varchar("ip", { length: 45 }),
    createdAt: datetime("created_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    uniqueIndex("uq_refresh_tokens_token_hash").on(t.tokenHash),
    index("idx_refresh_tokens_user_active").on(
      t.userId,
      t.revokedAt,
      t.expiresAt,
    ),
    index("idx_refresh_tokens_user_session").on(
      t.userId,
      t.sessionId,
      t.revokedAt,
    ),
    foreignKey({
      columns: [t.replacedById],
      foreignColumns: [t.id],
      name: "fk_refresh_tokens_replaced_by",
    }).onDelete("set null"),
  ],
);
