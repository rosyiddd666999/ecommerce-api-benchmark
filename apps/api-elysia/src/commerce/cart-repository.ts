import { and, asc, eq } from "drizzle-orm";
import type { ProductRepository } from "../catalog/product-repository";
import type { Database } from "../db";
import { isDuplicateKeyError } from "../db/errors";
import { products } from "../db/schema/catalog";
import { cartItems, carts } from "../db/schema/commerce";
import {
  InsufficientStockError,
  NotFoundAppError,
  ValidationAppError,
} from "../errors/app-error";

export interface CartItemRecord {
  id: number;
  productId: number;
  title: string;
  quantity: number;
  color: string | null;
  unitPrice: number;
  lineTotal: number;
  availableStock: number;
}

export interface CartRecord {
  id: number;
  items: CartItemRecord[];
  subtotal: number;
  totalItems: number;
}

export interface PublicCartItem {
  id: number;
  product_id: number;
  title: string;
  quantity: number;
  color: string | null;
  unit_price: number;
  line_total: number;
  available_stock: number;
}

export interface PublicCart {
  id: number;
  items: PublicCartItem[];
  subtotal: number;
  total_items: number;
}

export interface AddCartItemInput {
  productId: number;
  quantity: number;
  color?: string | null;
}

export interface CartRepository {
  getCart(userId: number): Promise<CartRecord>;
  addItem(userId: number, input: AddCartItemInput): Promise<CartRecord>;
  updateItemQuantity(
    userId: number,
    itemId: number,
    quantity: number,
  ): Promise<CartRecord>;
  removeItem(userId: number, itemId: number): Promise<CartRecord>;
  clearCart(userId: number): Promise<CartRecord>;
}

export function toPublicCart(cart: CartRecord): PublicCart {
  return {
    id: cart.id,
    items: cart.items.map((item) => ({
      id: item.id,
      product_id: item.productId,
      title: item.title,
      quantity: item.quantity,
      color: item.color,
      unit_price: item.unitPrice,
      line_total: item.lineTotal,
      available_stock: item.availableStock,
    })),
    subtotal: cart.subtotal,
    total_items: cart.totalItems,
  };
}

function normalizeColor(rawColor: string | null | undefined): string {
  return rawColor?.trim() ?? "";
}

function validatePositiveQuantity(quantity: number, path: string): void {
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw new ValidationAppError("Request validation failed", {
      details: [{ path, message: "Quantity must be an integer >= 1" }],
    });
  }
}

function validateColorChoice(
  productColors: readonly string[],
  normalizedColor: string,
): void {
  if (
    normalizedColor.length > 0 &&
    productColors.length > 0 &&
    !productColors.includes(normalizedColor)
  ) {
    throw new ValidationAppError("Request validation failed", {
      details: [
        {
          path: "body.color",
          message: `Color '${normalizedColor}' is not available for this product`,
        },
      ],
    });
  }
}

function computeEffectiveUnitPrice(
  price: number,
  priceAfterDiscount: number | null,
): number {
  return priceAfterDiscount ?? price;
}

function buildCartSummary(cartId: number, items: CartItemRecord[]): CartRecord {
  let subtotal = 0;
  let totalItems = 0;
  for (const item of items) {
    subtotal += item.lineTotal;
    totalItems += item.quantity;
  }

  return {
    id: cartId,
    items,
    subtotal,
    totalItems,
  };
}

type DbExecutor = Pick<Database, "select" | "insert" | "update" | "delete">;

export class MySqlCartRepository implements CartRepository {
  constructor(private readonly db: Database) {}

  private async ensureCartId(
    executor: DbExecutor,
    userId: number,
  ): Promise<number> {
    const [existing] = await executor
      .select({ id: carts.id })
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);

    if (existing) {
      return existing.id;
    }

    try {
      const [inserted] = await executor.insert(carts).values({ userId });
      return Number(inserted.insertId);
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }

      const [raced] = await executor
        .select({ id: carts.id })
        .from(carts)
        .where(eq(carts.userId, userId))
        .limit(1);

      if (!raced) {
        throw error;
      }

      return raced.id;
    }
  }

  private async hydrateCart(
    executor: DbExecutor,
    cartId: number,
  ): Promise<CartRecord> {
    const rows = await executor
      .select({
        id: cartItems.id,
        productId: cartItems.productId,
        quantity: cartItems.quantity,
        color: cartItems.color,
        title: products.title,
        price: products.price,
        priceAfterDiscount: products.priceAfterDiscount,
        availableStock: products.quantity,
      })
      .from(cartItems)
      .innerJoin(products, eq(cartItems.productId, products.id))
      .where(and(eq(cartItems.cartId, cartId), eq(products.active, true)))
      .orderBy(asc(cartItems.id));

    const items: CartItemRecord[] = rows.map((row) => {
      const unitPrice = computeEffectiveUnitPrice(
        row.price,
        row.priceAfterDiscount,
      );
      return {
        id: row.id,
        productId: row.productId,
        title: row.title,
        quantity: row.quantity,
        color: row.color.length > 0 ? row.color : null,
        unitPrice,
        lineTotal: unitPrice * row.quantity,
        availableStock: row.availableStock,
      };
    });

    return buildCartSummary(cartId, items);
  }

  async getCart(userId: number): Promise<CartRecord> {
    const cartId = await this.ensureCartId(this.db, userId);
    return this.hydrateCart(this.db, cartId);
  }

  async addItem(userId: number, input: AddCartItemInput): Promise<CartRecord> {
    validatePositiveQuantity(input.quantity, "body.quantity");
    const normalizedColor = normalizeColor(input.color);

    const cartId = await this.db.transaction(async (tx) => {
      const [product] = await tx
        .select({
          id: products.id,
          active: products.active,
          quantity: products.quantity,
          colors: products.colors,
        })
        .from(products)
        .where(eq(products.id, input.productId))
        .limit(1);

      if (!product?.active) {
        throw new NotFoundAppError("Product not found");
      }

      validateColorChoice(product.colors ?? [], normalizedColor);

      const resolvedCartId = await this.ensureCartId(tx, userId);
      const [existingItem] = await tx
        .select({
          id: cartItems.id,
          quantity: cartItems.quantity,
        })
        .from(cartItems)
        .where(
          and(
            eq(cartItems.cartId, resolvedCartId),
            eq(cartItems.productId, input.productId),
            eq(cartItems.color, normalizedColor),
          ),
        )
        .limit(1)
        .for("update");

      const nextQuantity = (existingItem?.quantity ?? 0) + input.quantity;
      if (nextQuantity > product.quantity) {
        throw new InsufficientStockError(
          `Requested quantity (${nextQuantity}) exceeds available stock (${product.quantity})`,
        );
      }

      if (existingItem) {
        await tx
          .update(cartItems)
          .set({ quantity: nextQuantity })
          .where(eq(cartItems.id, existingItem.id));
      } else {
        await tx.insert(cartItems).values({
          cartId: resolvedCartId,
          productId: input.productId,
          quantity: nextQuantity,
          color: normalizedColor,
        });
      }

      return resolvedCartId;
    });

    return this.hydrateCart(this.db, cartId);
  }

  async updateItemQuantity(
    userId: number,
    itemId: number,
    quantity: number,
  ): Promise<CartRecord> {
    validatePositiveQuantity(quantity, "body.quantity");

    const cartId = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          itemId: cartItems.id,
          cartId: cartItems.cartId,
          productActive: products.active,
          availableStock: products.quantity,
        })
        .from(cartItems)
        .innerJoin(carts, eq(cartItems.cartId, carts.id))
        .innerJoin(products, eq(cartItems.productId, products.id))
        .where(and(eq(cartItems.id, itemId), eq(carts.userId, userId)))
        .limit(1)
        .for("update");

      if (!row) {
        throw new NotFoundAppError("Cart item not found");
      }

      if (!row.productActive) {
        throw new NotFoundAppError("Product not found");
      }

      if (quantity > row.availableStock) {
        throw new InsufficientStockError(
          `Requested quantity (${quantity}) exceeds available stock (${row.availableStock})`,
        );
      }

      await tx
        .update(cartItems)
        .set({ quantity })
        .where(eq(cartItems.id, row.itemId));

      return row.cartId;
    });

    return this.hydrateCart(this.db, cartId);
  }

  async removeItem(userId: number, itemId: number): Promise<CartRecord> {
    const [row] = await this.db
      .select({
        itemId: cartItems.id,
        cartId: cartItems.cartId,
      })
      .from(cartItems)
      .innerJoin(carts, eq(cartItems.cartId, carts.id))
      .where(and(eq(cartItems.id, itemId), eq(carts.userId, userId)))
      .limit(1);

    if (!row) {
      throw new NotFoundAppError("Cart item not found");
    }

    await this.db.delete(cartItems).where(eq(cartItems.id, row.itemId));
    return this.hydrateCart(this.db, row.cartId);
  }

  async clearCart(userId: number): Promise<CartRecord> {
    const cartId = await this.ensureCartId(this.db, userId);
    await this.db.delete(cartItems).where(eq(cartItems.cartId, cartId));
    return buildCartSummary(cartId, []);
  }
}

interface StoredMemoryCartItem {
  id: number;
  cartId: number;
  productId: number;
  quantity: number;
  color: string;
}

/**
 * In-memory CartRepository backed by ProductRepository for deterministic unit tests.
 */
export class MemoryCartRepository implements CartRepository {
  private nextCartId = 1;
  private nextItemId = 1;
  private readonly cartIdByUserId = new Map<number, number>();
  private readonly itemsById = new Map<number, StoredMemoryCartItem>();

  constructor(private readonly products: ProductRepository) {}

  private ensureCartId(userId: number): number {
    const existing = this.cartIdByUserId.get(userId);
    if (existing !== undefined) {
      return existing;
    }

    const id = this.nextCartId++;
    this.cartIdByUserId.set(userId, id);
    return id;
  }

  private async hydrateCart(cartId: number): Promise<CartRecord> {
    const cartRows = Array.from(this.itemsById.values())
      .filter((item) => item.cartId === cartId)
      .sort((a, b) => a.id - b.id);

    const resolvedItems: CartItemRecord[] = [];
    for (const row of cartRows) {
      const product = await this.products.findById(row.productId);
      if (!product) {
        continue;
      }

      const unitPrice = computeEffectiveUnitPrice(
        product.price,
        product.priceAfterDiscount,
      );
      resolvedItems.push({
        id: row.id,
        productId: row.productId,
        title: product.title,
        quantity: row.quantity,
        color: row.color.length > 0 ? row.color : null,
        unitPrice,
        lineTotal: unitPrice * row.quantity,
        availableStock: product.quantity,
      });
    }

    return buildCartSummary(cartId, resolvedItems);
  }

  async getCart(userId: number): Promise<CartRecord> {
    const cartId = this.ensureCartId(userId);
    return this.hydrateCart(cartId);
  }

  async addItem(userId: number, input: AddCartItemInput): Promise<CartRecord> {
    validatePositiveQuantity(input.quantity, "body.quantity");
    const normalizedColor = normalizeColor(input.color);

    const product = await this.products.findById(input.productId);
    if (!product) {
      throw new NotFoundAppError("Product not found");
    }

    validateColorChoice(product.colors, normalizedColor);

    const cartId = this.ensureCartId(userId);
    const existing = Array.from(this.itemsById.values()).find(
      (item) =>
        item.cartId === cartId &&
        item.productId === input.productId &&
        item.color === normalizedColor,
    );

    const nextQuantity = (existing?.quantity ?? 0) + input.quantity;
    if (nextQuantity > product.quantity) {
      throw new InsufficientStockError(
        `Requested quantity (${nextQuantity}) exceeds available stock (${product.quantity})`,
      );
    }

    if (existing) {
      existing.quantity = nextQuantity;
    } else {
      const id = this.nextItemId++;
      this.itemsById.set(id, {
        id,
        cartId,
        productId: input.productId,
        quantity: nextQuantity,
        color: normalizedColor,
      });
    }

    return this.hydrateCart(cartId);
  }

  async updateItemQuantity(
    userId: number,
    itemId: number,
    quantity: number,
  ): Promise<CartRecord> {
    validatePositiveQuantity(quantity, "body.quantity");

    const cartId = this.ensureCartId(userId);
    const existing = this.itemsById.get(itemId);
    if (!existing || existing.cartId !== cartId) {
      throw new NotFoundAppError("Cart item not found");
    }

    const product = await this.products.findById(existing.productId);
    if (!product) {
      throw new NotFoundAppError("Product not found");
    }

    if (quantity > product.quantity) {
      throw new InsufficientStockError(
        `Requested quantity (${quantity}) exceeds available stock (${product.quantity})`,
      );
    }

    existing.quantity = quantity;
    return this.hydrateCart(cartId);
  }

  async removeItem(userId: number, itemId: number): Promise<CartRecord> {
    const cartId = this.ensureCartId(userId);
    const existing = this.itemsById.get(itemId);
    if (!existing || existing.cartId !== cartId) {
      throw new NotFoundAppError("Cart item not found");
    }

    this.itemsById.delete(itemId);
    return this.hydrateCart(cartId);
  }

  async clearCart(userId: number): Promise<CartRecord> {
    const cartId = this.ensureCartId(userId);
    for (const [id, item] of this.itemsById.entries()) {
      if (item.cartId === cartId) {
        this.itemsById.delete(id);
      }
    }
    return buildCartSummary(cartId, []);
  }
}
