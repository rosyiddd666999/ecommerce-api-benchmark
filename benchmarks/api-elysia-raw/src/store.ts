import { createHash } from "node:crypto";
import type {
  Pool,
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import mysql from "mysql2/promise";

export const ALLOWED_PRODUCT_SORTS = [
  "id",
  "-id",
  "created_at",
  "-created_at",
  "price",
  "-price",
  "title",
  "-title",
] as const;

export type ProductSort = (typeof ALLOWED_PRODUCT_SORTS)[number];

export interface PublicProduct {
  id: number;
  title: string;
  slug: string;
  description: string;
  price: number;
  price_after_discount: number | null;
  quantity: number;
  sold: number;
  colors: string[];
  category_id: number;
  category: {
    id: number;
    name: string;
    slug: string;
  };
  image_cover_url: string | null;
  images: string[];
  ratings_average: number | null;
  ratings_quantity: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProductListQuery {
  page: number;
  limit: number;
  sort: ProductSort;
  categoryId?: number;
  minPrice?: number;
  maxPrice?: number;
  q?: string;
}

export interface ProductListResult {
  data: PublicProduct[];
  meta: {
    page: number;
    limit: number;
    total: number;
    total_pages: number;
  };
}

export interface CheckoutItemInput {
  product_id: number;
  quantity: number;
  color?: string | null;
}

export interface ShippingAddressInput {
  recipient: string;
  phone: string;
  street: string;
  city: string;
  postal_code: string;
  country: string;
}

export interface CheckoutInput {
  userId: number;
  items: CheckoutItemInput[];
  shippingAddress: ShippingAddressInput;
  couponCode?: string | null;
  idempotencyKey: string;
  idempotencyPayloadHash: string;
  shippingFlatIdr: number;
}

export interface PublicCheckoutOrder {
  id: number;
  status: string;
  payment_status: string;
  subtotal: number;
  discount: number;
  tax: number;
  shipping_price: number;
  total: number;
  payment: {
    provider: "mock";
    checkout_url: string;
    session_id: string;
  };
}

export class BenchmarkAppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: Array<{ path?: string; message: string }>,
  ) {
    super(message);
    this.name = "BenchmarkAppError";
  }
}

export interface RawBenchmarkStore {
  listProducts(query: ProductListQuery): Promise<ProductListResult>;
  createOrder(input: CheckoutInput): Promise<PublicCheckoutOrder>;
  close(): Promise<void>;
}

const ORDER_BY_SQL: Record<ProductSort, string> = {
  id: "p.id ASC",
  "-id": "p.id DESC",
  created_at: "p.created_at ASC, p.id ASC",
  "-created_at": "p.created_at DESC, p.id DESC",
  price: "p.price ASC, p.id ASC",
  "-price": "p.price DESC, p.id DESC",
  title: "p.title ASC, p.id ASC",
  "-title": "p.title DESC, p.id DESC",
};

export function computeCanonicalOrderPayloadHash(input: {
  items: CheckoutItemInput[];
  shippingAddress: ShippingAddressInput;
  couponCode?: string | null;
}): string {
  const canonical = {
    mode: "direct",
    items: input.items.map((item) => ({
      product_id: item.product_id,
      quantity: item.quantity,
      color: item.color?.trim() || null,
    })),
    shipping_address: {
      recipient: input.shippingAddress.recipient.trim(),
      phone: input.shippingAddress.phone.trim(),
      street: input.shippingAddress.street.trim(),
      city: input.shippingAddress.city.trim(),
      postal_code: input.shippingAddress.postal_code.trim(),
      country: input.shippingAddress.country.trim().toUpperCase(),
    },
    coupon_code: input.couponCode?.trim().toUpperCase() || null,
  };

  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function parseJsonStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item));
  }
  if (typeof raw === "string" && raw.length > 0) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function toIsoString(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function isDuplicateEntryError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "errno" in error &&
    (error as { errno?: number }).errno === 1062
  );
}

interface ProductJoinedRow extends RowDataPacket {
  id: number;
  title: string;
  slug: string;
  description: string;
  price: number;
  price_after_discount: number | null;
  quantity: number;
  sold: number;
  colors: string | string[] | null;
  category_id: number;
  category_name: string;
  category_slug: string;
  image_cover_key: string | null;
  images: string | string[] | null;
  ratings_average: string | number | null;
  ratings_quantity: number;
  active: number | boolean;
  created_at: Date | string;
  updated_at: Date | string;
}

interface CountRow extends RowDataPacket {
  total: number;
}

interface ExistingOrderRow extends RowDataPacket {
  id: number;
  status: string;
  payment_status: string;
  subtotal: number;
  discount: number;
  tax: number;
  shipping_price: number;
  total: number;
  idempotency_payload_hash: string | null;
  stripe_session_id: string | null;
}

interface LockedProductRow extends RowDataPacket {
  id: number;
  title: string;
  price: number;
  price_after_discount: number | null;
  quantity: number;
  colors: string | string[] | null;
  active: number | boolean;
}

export class MySqlRawBenchmarkStore implements RawBenchmarkStore {
  private readonly pool: Pool;

  constructor(
    databaseUrl: string,
    poolSize: number,
    private readonly s3PublicUrl: string,
    private readonly stripeSuccessBaseUrl: string,
  ) {
    this.pool = mysql.createPool({
      uri: databaseUrl,
      connectionLimit: poolSize,
      waitForConnections: true,
      enableKeepAlive: true,
      timezone: "Z",
    });
  }

  private buildPaymentMetadata(
    orderId: number,
    sessionId: string,
  ): PublicCheckoutOrder["payment"] {
    return {
      provider: "mock",
      session_id: sessionId,
      checkout_url: `${this.stripeSuccessBaseUrl}/checkout/mock?session_id=${encodeURIComponent(sessionId)}&order_id=${orderId}`,
    };
  }

  private resolveAssetUrl(key: string | null): string | null {
    if (!key) {
      return null;
    }
    const clean = key.replace(/^\/+/, "");
    return `${this.s3PublicUrl}/${clean}`;
  }

  async listProducts(query: ProductListQuery): Promise<ProductListResult> {
    const conditions: string[] = ["p.active = 1"];
    const params: Array<string | number> = [];

    if (query.categoryId !== undefined) {
      conditions.push("p.category_id = ?");
      params.push(query.categoryId);
    }
    if (query.minPrice !== undefined) {
      conditions.push("p.price >= ?");
      params.push(query.minPrice);
    }
    if (query.maxPrice !== undefined) {
      conditions.push("p.price <= ?");
      params.push(query.maxPrice);
    }
    const trimmedSearch = query.q?.trim();
    if (trimmedSearch) {
      const escaped = trimmedSearch
        .replaceAll("\\", "\\\\")
        .replaceAll("%", "\\%")
        .replaceAll("_", "\\_");
      conditions.push("p.title LIKE ?");
      params.push(`%${escaped}%`);
    }

    const whereSql = conditions.join(" AND ");
    const orderBySql = ORDER_BY_SQL[query.sort];
    const offset = (query.page - 1) * query.limit;

    const listSql = `
      SELECT
        p.id, p.title, p.slug, p.description, p.price, p.price_after_discount,
        p.quantity, p.sold, p.colors, p.category_id,
        c.name AS category_name, c.slug AS category_slug,
        p.image_cover_key, p.images, p.ratings_average, p.ratings_quantity,
        p.active, p.created_at, p.updated_at
      FROM products p
      INNER JOIN categories c ON c.id = p.category_id
      WHERE ${whereSql}
      ORDER BY ${orderBySql}
      LIMIT ? OFFSET ?
    `;

    const countSql = `
      SELECT COUNT(*) AS total
      FROM products p
      WHERE ${whereSql}
    `;

    const [listResult, countResult] = await Promise.all([
      this.pool.query<ProductJoinedRow[]>(listSql, [
        ...params,
        query.limit,
        offset,
      ]),
      this.pool.query<CountRow[]>(countSql, params),
    ]);

    const rows = listResult[0];
    const total = Number(countResult[0][0]?.total ?? 0);

    const data: PublicProduct[] = rows.map((row) => ({
      id: Number(row.id),
      title: row.title,
      slug: row.slug,
      description: row.description,
      price: Number(row.price),
      price_after_discount:
        row.price_after_discount === null
          ? null
          : Number(row.price_after_discount),
      quantity: Number(row.quantity),
      sold: Number(row.sold),
      colors: parseJsonStringArray(row.colors),
      category_id: Number(row.category_id),
      category: {
        id: Number(row.category_id),
        name: row.category_name,
        slug: row.category_slug,
      },
      image_cover_url: this.resolveAssetUrl(row.image_cover_key),
      images: parseJsonStringArray(row.images).map(
        (key) => this.resolveAssetUrl(key) ?? key,
      ),
      ratings_average:
        row.ratings_average === null ? null : Number(row.ratings_average),
      ratings_quantity: Number(row.ratings_quantity),
      active: Boolean(row.active),
      created_at: toIsoString(row.created_at),
      updated_at: toIsoString(row.updated_at),
    }));

    return {
      data,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        total_pages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  private async findOrderByIdempotencyKey(
    userId: number,
    idempotencyKey: string,
  ): Promise<ExistingOrderRow | null> {
    const [rows] = await this.pool.query<ExistingOrderRow[]>(
      `SELECT id, status, payment_status, subtotal, discount, tax, shipping_price, total,
              idempotency_payload_hash, stripe_session_id
       FROM orders
       WHERE user_id = ? AND idempotency_key = ?
       LIMIT 1`,
      [userId, idempotencyKey],
    );
    return rows[0] ?? null;
  }

  private toReplayResponse(existing: ExistingOrderRow): PublicCheckoutOrder {
    const orderId = Number(existing.id);
    const sessionId = existing.stripe_session_id ?? `cs_mock_${orderId}`;
    return {
      id: orderId,
      status: existing.status,
      payment_status: existing.payment_status,
      subtotal: Number(existing.subtotal),
      discount: Number(existing.discount),
      tax: Number(existing.tax),
      shipping_price: Number(existing.shipping_price),
      total: Number(existing.total),
      payment: this.buildPaymentMetadata(orderId, sessionId),
    };
  }

  async createOrder(input: CheckoutInput): Promise<PublicCheckoutOrder> {
    const existing = await this.findOrderByIdempotencyKey(
      input.userId,
      input.idempotencyKey,
    );
    if (existing) {
      if (existing.idempotency_payload_hash !== input.idempotencyPayloadHash) {
        throw new BenchmarkAppError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key was already used with a different checkout payload",
        );
      }
      return this.toReplayResponse(existing);
    }

    const requestedByProduct = new Map<number, number>();
    for (const item of input.items) {
      requestedByProduct.set(
        item.product_id,
        (requestedByProduct.get(item.product_id) ?? 0) + item.quantity,
      );
    }
    const sortedProductIds = Array.from(requestedByProduct.keys()).sort(
      (a, b) => a - b,
    );

    let conn: PoolConnection | null = null;
    try {
      conn = await this.pool.getConnection();
      await conn.beginTransaction();

      const [userRows] = await conn.query<RowDataPacket[]>(
        "SELECT id FROM users WHERE id = ? LIMIT 1",
        [input.userId],
      );
      if (userRows.length === 0) {
        throw new BenchmarkAppError(404, "NOT_FOUND", "User not found");
      }

      const placeholders = sortedProductIds.map(() => "?").join(", ");
      const [lockedProducts] = await conn.query<LockedProductRow[]>(
        `SELECT id, title, price, price_after_discount, quantity, colors, active
         FROM products
         WHERE id IN (${placeholders})
         ORDER BY id ASC
         FOR UPDATE`,
        sortedProductIds,
      );

      const productMap = new Map<number, LockedProductRow>();
      for (const p of lockedProducts) {
        productMap.set(Number(p.id), p);
      }

      for (const productId of sortedProductIds) {
        const product = productMap.get(productId);
        if (!product?.active) {
          throw new BenchmarkAppError(404, "NOT_FOUND", "Product not found");
        }
        const needed = requestedByProduct.get(productId) ?? 0;
        if (needed > Number(product.quantity)) {
          throw new BenchmarkAppError(
            409,
            "INSUFFICIENT_STOCK",
            `Insufficient stock for product ${productId}: requested ${needed}, available ${product.quantity}`,
          );
        }
      }

      let subtotal = 0;
      const preparedItems = input.items.map((item, idx) => {
        const product = productMap.get(item.product_id);
        if (!product) {
          throw new BenchmarkAppError(404, "NOT_FOUND", "Product not found");
        }
        const color = item.color?.trim() || null;
        const availableColors = parseJsonStringArray(product.colors);
        if (
          color !== null &&
          availableColors.length > 0 &&
          !availableColors.includes(color)
        ) {
          throw new BenchmarkAppError(
            400,
            "VALIDATION_ERROR",
            "Request validation failed",
            [
              {
                path: `body.items.${idx}.color`,
                message: `Color '${color}' is not available for product ${item.product_id}`,
              },
            ],
          );
        }

        const unitPrice =
          product.price_after_discount !== null
            ? Number(product.price_after_discount)
            : Number(product.price);
        const lineTotal = unitPrice * item.quantity;
        subtotal += lineTotal;

        return {
          productId: Number(product.id),
          productTitle: product.title,
          quantity: item.quantity,
          color,
          unitPrice,
          lineTotal,
        };
      });

      const discount = 0;
      const tax = Math.round(subtotal * 0.02);
      const shippingPrice = input.shippingFlatIdr;
      const total = subtotal + tax + shippingPrice;

      for (const productId of sortedProductIds) {
        const decrement = requestedByProduct.get(productId) ?? 0;
        await conn.query(
          "UPDATE products SET quantity = quantity - ?, sold = sold + ? WHERE id = ?",
          [decrement, decrement, productId],
        );
      }

      const [orderInsert] = await conn.query<ResultSetHeader>(
        `INSERT INTO orders
         (user_id, status, payment_status, subtotal, discount, tax, shipping_price, total,
          shipping_address, idempotency_key, idempotency_payload_hash)
         VALUES (?, 'pending', 'pending', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.userId,
          subtotal,
          discount,
          tax,
          shippingPrice,
          total,
          JSON.stringify(input.shippingAddress),
          input.idempotencyKey,
          input.idempotencyPayloadHash,
        ],
      );
      const orderId = Number(orderInsert.insertId);
      const sessionSuffix = crypto
        .randomUUID()
        .replaceAll("-", "")
        .slice(0, 12);
      const sessionId = `cs_mock_${orderId}_${sessionSuffix}`;

      await conn.query("UPDATE orders SET stripe_session_id = ? WHERE id = ?", [
        sessionId,
        orderId,
      ]);

      const itemValuesSql = preparedItems
        .map(() => "(?, ?, ?, ?, ?, ?, ?)")
        .join(", ");
      const itemParams: Array<string | number | null> = [];
      for (const item of preparedItems) {
        itemParams.push(
          orderId,
          item.productId,
          item.productTitle,
          item.quantity,
          item.color,
          item.unitPrice,
          item.lineTotal,
        );
      }
      await conn.query(
        `INSERT INTO order_items
         (order_id, product_id, product_title, quantity, color, unit_price, line_total)
         VALUES ${itemValuesSql}`,
        itemParams,
      );

      await conn.query("INSERT INTO outbox (topic, payload) VALUES (?, ?)", [
        "email.order_created",
        JSON.stringify({
          order_id: orderId,
          user_id: input.userId,
          subtotal,
          discount,
          tax,
          shipping_price: shippingPrice,
          total,
        }),
      ]);

      await conn.commit();

      return {
        id: orderId,
        status: "pending",
        payment_status: "pending",
        subtotal,
        discount,
        tax,
        shipping_price: shippingPrice,
        total,
        payment: this.buildPaymentMetadata(orderId, sessionId),
      };
    } catch (error) {
      if (conn) {
        try {
          await conn.rollback();
        } catch {
          // Ignore rollback failure on dead connection.
        }
      }
      if (isDuplicateEntryError(error)) {
        const raced = await this.findOrderByIdempotencyKey(
          input.userId,
          input.idempotencyKey,
        );
        if (raced) {
          if (raced.idempotency_payload_hash !== input.idempotencyPayloadHash) {
            throw new BenchmarkAppError(
              409,
              "IDEMPOTENCY_CONFLICT",
              "Idempotency-Key was already used with a different checkout payload",
            );
          }
          return this.toReplayResponse(raced);
        }
      }
      throw error;
    } finally {
      conn?.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
