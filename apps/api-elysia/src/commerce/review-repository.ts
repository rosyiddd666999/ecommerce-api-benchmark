import { and, count, desc, eq } from "drizzle-orm";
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
import { orderItems, orders, reviews } from "../db/schema/commerce";
import {
  ConflictError,
  ForbiddenError,
  NotFoundAppError,
  UnprocessableError,
  ValidationAppError,
} from "../errors/app-error";
import type { UserRepository } from "../users/repository";
import type { MemoryOrderRepository } from "./order-repository";

export interface ReviewRecord {
  id: number;
  productId: number;
  userId: number;
  userName: string;
  orderItemId: number;
  rating: number;
  comment: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicReview {
  id: number;
  product_id: number;
  user_id: number;
  user_name: string;
  order_item_id: number;
  rating: number;
  comment: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateReviewInput {
  productId: number;
  userId: number;
  orderItemId: number;
  rating: number;
  comment?: string | null;
}

export interface UpdateReviewInput {
  rating?: number;
  comment?: string | null;
}

export interface ReviewListQuery {
  page: number;
  limit: number;
}

export interface ReviewRepository {
  listByProduct(
    productId: number,
    query: ReviewListQuery,
  ): Promise<{ items: ReviewRecord[]; total: number; meta: PaginationMeta }>;
  create(input: CreateReviewInput): Promise<ReviewRecord>;
  update(
    reviewId: number,
    actorUserId: number,
    input: UpdateReviewInput,
  ): Promise<ReviewRecord>;
  delete(
    reviewId: number,
    actor: { userId: number; role: UserRole },
  ): Promise<{ productId: number }>;
}

export function toPublicReview(review: ReviewRecord): PublicReview {
  return {
    id: review.id,
    product_id: review.productId,
    user_id: review.userId,
    user_name: review.userName,
    order_item_id: review.orderItemId,
    rating: review.rating,
    comment: review.comment,
    created_at: review.createdAt.toISOString(),
    updated_at: review.updatedAt.toISOString(),
  };
}

function validateRating(rating: number, path = "body.rating"): void {
  if (!Number.isSafeInteger(rating) || rating < 1 || rating > 5) {
    throw new ValidationAppError("Request validation failed", {
      details: [{ path, message: "rating must be an integer between 1 and 5" }],
    });
  }
}

function normalizeComment(
  raw: string | null | undefined,
): string | null | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length > 2000) {
    throw new ValidationAppError("Request validation failed", {
      details: [
        {
          path: "body.comment",
          message: "comment must be at most 2000 characters",
        },
      ],
    });
  }
  return trimmed.length > 0 ? trimmed : null;
}

function computeRatingStats(ratings: readonly number[]): {
  ratingsAverage: number | null;
  ratingsQuantity: number;
} {
  if (ratings.length === 0) {
    return { ratingsAverage: null, ratingsQuantity: 0 };
  }
  const sum = ratings.reduce((acc, r) => acc + r, 0);
  const average = Math.round((sum / ratings.length) * 100) / 100;
  return { ratingsAverage: average, ratingsQuantity: ratings.length };
}

export class MySqlReviewRepository implements ReviewRepository {
  constructor(private readonly db: Database) {}

  private async recalculateProductRatingTx(
    tx: Pick<Database, "select" | "update">,
    productId: number,
  ): Promise<void> {
    await tx
      .select({ id: products.id })
      .from(products)
      .where(eq(products.id, productId))
      .limit(1)
      .for("update");

    const ratingRows = await tx
      .select({ rating: reviews.rating })
      .from(reviews)
      .where(eq(reviews.productId, productId))
      .for("update");

    const stats = computeRatingStats(ratingRows.map((r) => r.rating));
    await tx
      .update(products)
      .set({
        ratingsAverage: stats.ratingsAverage,
        ratingsQuantity: stats.ratingsQuantity,
      })
      .where(eq(products.id, productId));
  }

  private async findById(id: number): Promise<ReviewRecord | null> {
    const [row] = await this.db
      .select({
        id: reviews.id,
        productId: reviews.productId,
        userId: reviews.userId,
        userName: users.name,
        orderItemId: reviews.orderItemId,
        rating: reviews.rating,
        comment: reviews.comment,
        createdAt: reviews.createdAt,
        updatedAt: reviews.updatedAt,
      })
      .from(reviews)
      .innerJoin(users, eq(reviews.userId, users.id))
      .where(eq(reviews.id, id))
      .limit(1);

    return row ?? null;
  }

  async listByProduct(
    productId: number,
    query: ReviewListQuery,
  ): Promise<{ items: ReviewRecord[]; total: number; meta: PaginationMeta }> {
    const [prod] = await this.db
      .select({ id: products.id, active: products.active })
      .from(products)
      .where(eq(products.id, productId))
      .limit(1);

    if (!prod?.active) {
      throw new NotFoundAppError("Product not found");
    }

    const offset = (query.page - 1) * query.limit;
    const [countRow] = await this.db
      .select({ total: count() })
      .from(reviews)
      .where(eq(reviews.productId, productId));
    const total = Number(countRow?.total ?? 0);

    const rows = await this.db
      .select({
        id: reviews.id,
        productId: reviews.productId,
        userId: reviews.userId,
        userName: users.name,
        orderItemId: reviews.orderItemId,
        rating: reviews.rating,
        comment: reviews.comment,
        createdAt: reviews.createdAt,
        updatedAt: reviews.updatedAt,
      })
      .from(reviews)
      .innerJoin(users, eq(reviews.userId, users.id))
      .where(eq(reviews.productId, productId))
      .orderBy(desc(reviews.createdAt), desc(reviews.id))
      .limit(query.limit)
      .offset(offset);

    return {
      items: rows,
      total,
      meta: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async create(input: CreateReviewInput): Promise<ReviewRecord> {
    validateRating(input.rating);
    const normalizedComment = normalizeComment(input.comment) ?? null;

    const createdId = await this.db.transaction(async (tx) => {
      const [prod] = await tx
        .select({ id: products.id, active: products.active })
        .from(products)
        .where(eq(products.id, input.productId))
        .limit(1);

      if (!prod?.active) {
        throw new NotFoundAppError("Product not found");
      }

      const [purchase] = await tx
        .select({
          orderItemId: orderItems.id,
          productId: orderItems.productId,
          orderUserId: orders.userId,
          orderStatus: orders.status,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(eq(orderItems.id, input.orderItemId))
        .limit(1)
        .for("update");

      if (!purchase || purchase.orderUserId !== input.userId) {
        throw new NotFoundAppError("Order item not found");
      }

      if (purchase.productId !== input.productId) {
        throw new ValidationAppError("Request validation failed", {
          details: [
            {
              path: "body.order_item_id",
              message: "Order item does not match the target product",
            },
          ],
        });
      }

      if (purchase.orderStatus !== "delivered") {
        throw new UnprocessableError(
          "Only items from delivered orders can be reviewed",
        );
      }

      let reviewId: number;
      try {
        const [inserted] = await tx.insert(reviews).values({
          productId: input.productId,
          userId: input.userId,
          orderItemId: input.orderItemId,
          rating: input.rating,
          comment: normalizedComment,
        });
        reviewId = Number(inserted.insertId);
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw new ConflictError("This order item has already been reviewed");
        }
        throw error;
      }

      await this.recalculateProductRatingTx(tx, input.productId);
      return reviewId;
    });

    const created = await this.findById(createdId);
    if (!created) {
      throw new Error("Created review could not be loaded");
    }
    return created;
  }

  async update(
    reviewId: number,
    actorUserId: number,
    input: UpdateReviewInput,
  ): Promise<ReviewRecord> {
    if (input.rating !== undefined) {
      validateRating(input.rating);
    }
    const normalizedComment = normalizeComment(input.comment);

    await this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(reviews)
        .where(eq(reviews.id, reviewId))
        .limit(1)
        .for("update");

      if (!existing) {
        throw new NotFoundAppError("Review not found");
      }

      if (existing.userId !== actorUserId) {
        throw new ForbiddenError("You can only update your own review");
      }

      await tx
        .update(reviews)
        .set({
          rating: input.rating ?? existing.rating,
          comment:
            normalizedComment !== undefined
              ? normalizedComment
              : existing.comment,
        })
        .where(eq(reviews.id, reviewId));

      await this.recalculateProductRatingTx(tx, existing.productId);
    });

    const updated = await this.findById(reviewId);
    if (!updated) {
      throw new NotFoundAppError("Review not found");
    }
    return updated;
  }

  async delete(
    reviewId: number,
    actor: { userId: number; role: UserRole },
  ): Promise<{ productId: number }> {
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          id: reviews.id,
          userId: reviews.userId,
          productId: reviews.productId,
        })
        .from(reviews)
        .where(eq(reviews.id, reviewId))
        .limit(1)
        .for("update");

      if (!existing) {
        throw new NotFoundAppError("Review not found");
      }

      if (actor.role !== "admin" && existing.userId !== actor.userId) {
        throw new ForbiddenError(
          "You do not have permission to delete this review",
        );
      }

      await tx.delete(reviews).where(and(eq(reviews.id, reviewId)));
      await this.recalculateProductRatingTx(tx, existing.productId);
      return { productId: existing.productId };
    });
  }
}

export interface MemoryReviewRepositoryDeps {
  users: UserRepository;
  products: MemoryProductRepository;
  orders: MemoryOrderRepository;
}

/**
 * In-memory ReviewRepository synchronized with MemoryOrderRepository and MemoryProductRepository.
 */
export class MemoryReviewRepository implements ReviewRepository {
  private nextId = 1;
  private readonly itemsById = new Map<number, ReviewRecord>();
  private readonly orderItemIdsReviewed = new Set<number>();

  constructor(private readonly deps: MemoryReviewRepositoryDeps) {}

  private recalculateProductRatings(productId: number): void {
    const productRatings = Array.from(this.itemsById.values())
      .filter((r) => r.productId === productId)
      .map((r) => r.rating);

    const stats = computeRatingStats(productRatings);
    this.deps.products.updateRatingStats(
      productId,
      stats.ratingsAverage,
      stats.ratingsQuantity,
    );
  }

  async listByProduct(
    productId: number,
    query: ReviewListQuery,
  ): Promise<{ items: ReviewRecord[]; total: number; meta: PaginationMeta }> {
    const product = await this.deps.products.findById(productId);
    if (!product) {
      throw new NotFoundAppError("Product not found");
    }

    const matched = Array.from(this.itemsById.values())
      .filter((r) => r.productId === productId)
      .sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id,
      );

    const offset = (query.page - 1) * query.limit;
    return {
      items: matched.slice(offset, offset + query.limit),
      total: matched.length,
      meta: buildPaginationMeta(query.page, query.limit, matched.length),
    };
  }

  async create(input: CreateReviewInput): Promise<ReviewRecord> {
    validateRating(input.rating);
    const normalizedComment = normalizeComment(input.comment) ?? null;

    const product = await this.deps.products.findById(input.productId);
    if (!product) {
      throw new NotFoundAppError("Product not found");
    }

    const foundOrderItem = this.deps.orders.findOrderItemById(
      input.orderItemId,
    );
    if (!foundOrderItem || foundOrderItem.order.userId !== input.userId) {
      throw new NotFoundAppError("Order item not found");
    }

    if (foundOrderItem.item.productId !== input.productId) {
      throw new ValidationAppError("Request validation failed", {
        details: [
          {
            path: "body.order_item_id",
            message: "Order item does not match the target product",
          },
        ],
      });
    }

    if (foundOrderItem.order.status !== "delivered") {
      throw new UnprocessableError(
        "Only items from delivered orders can be reviewed",
      );
    }

    if (this.orderItemIdsReviewed.has(input.orderItemId)) {
      throw new ConflictError("This order item has already been reviewed");
    }

    const reviewer = await this.deps.users.findById(input.userId);
    const now = new Date();
    const record: ReviewRecord = {
      id: this.nextId++,
      productId: input.productId,
      userId: input.userId,
      userName: reviewer?.name ?? "Customer",
      orderItemId: input.orderItemId,
      rating: input.rating,
      comment: normalizedComment,
      createdAt: now,
      updatedAt: now,
    };

    this.itemsById.set(record.id, record);
    this.orderItemIdsReviewed.add(input.orderItemId);
    this.recalculateProductRatings(input.productId);
    return record;
  }

  async update(
    reviewId: number,
    actorUserId: number,
    input: UpdateReviewInput,
  ): Promise<ReviewRecord> {
    if (input.rating !== undefined) {
      validateRating(input.rating);
    }
    const normalizedComment = normalizeComment(input.comment);

    const existing = this.itemsById.get(reviewId);
    if (!existing) {
      throw new NotFoundAppError("Review not found");
    }

    if (existing.userId !== actorUserId) {
      throw new ForbiddenError("You can only update your own review");
    }

    const updated: ReviewRecord = {
      ...existing,
      rating: input.rating ?? existing.rating,
      comment:
        normalizedComment !== undefined ? normalizedComment : existing.comment,
      updatedAt: new Date(),
    };
    this.itemsById.set(reviewId, updated);
    this.recalculateProductRatings(existing.productId);
    return updated;
  }

  async delete(
    reviewId: number,
    actor: { userId: number; role: UserRole },
  ): Promise<{ productId: number }> {
    const existing = this.itemsById.get(reviewId);
    if (!existing) {
      throw new NotFoundAppError("Review not found");
    }

    if (actor.role !== "admin" && existing.userId !== actor.userId) {
      throw new ForbiddenError(
        "You do not have permission to delete this review",
      );
    }

    this.itemsById.delete(reviewId);
    this.orderItemIdsReviewed.delete(existing.orderItemId);
    this.recalculateProductRatings(existing.productId);
    return { productId: existing.productId };
  }
}
