import { and, count, desc, eq } from "drizzle-orm";
import {
  buildPaginationMeta,
  type PaginationMeta,
} from "../catalog/product-repository";
import type { Database } from "../db";
import { isDuplicateKeyError } from "../db/errors";
import { couponRedemptions, coupons } from "../db/schema/commerce";
import {
  ConflictError,
  CouponInvalidError,
  NotFoundAppError,
  ValidationAppError,
} from "../errors/app-error";

export type CouponType = "percent" | "fixed";

export interface CouponRecord {
  id: number;
  code: string;
  type: CouponType;
  value: number;
  minPurchase: number;
  maxDiscount: number | null;
  quota: number | null;
  perUserLimit: number;
  startsAt: Date;
  expiresAt: Date;
  active: boolean;
  createdBy: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicCoupon {
  id: number;
  code: string;
  type: CouponType;
  value: number;
  min_purchase: number;
  max_discount: number | null;
  quota: number | null;
  per_user_limit: number;
  starts_at: string;
  expires_at: string;
  active: boolean;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

export interface CreateCouponInput {
  code: string;
  type: CouponType;
  value: number;
  minPurchase?: number;
  maxDiscount?: number | null;
  quota?: number | null;
  perUserLimit?: number;
  startsAt: Date;
  expiresAt: Date;
  active?: boolean;
  createdBy?: number | null;
}

export interface UpdateCouponInput {
  code?: string;
  type?: CouponType;
  value?: number;
  minPurchase?: number;
  maxDiscount?: number | null;
  quota?: number | null;
  perUserLimit?: number;
  startsAt?: Date;
  expiresAt?: Date;
  active?: boolean;
}

export interface CouponListQuery {
  page: number;
  limit: number;
}

export interface CouponRedemptionCounts {
  totalRedemptions: number;
  userRedemptions: number;
}

export interface EvaluatedCouponDiscount {
  coupon: CouponRecord;
  discount: number;
  finalTotal: number;
}

export interface CouponRepository {
  list(
    query: CouponListQuery,
  ): Promise<{ items: CouponRecord[]; total: number; meta: PaginationMeta }>;
  findById(id: number): Promise<CouponRecord | null>;
  findByCode(code: string): Promise<CouponRecord | null>;
  create(input: CreateCouponInput): Promise<CouponRecord>;
  update(id: number, input: UpdateCouponInput): Promise<CouponRecord>;
  deactivate(id: number): Promise<void>;
  countRedemptions(
    couponId: number,
    userId: number,
  ): Promise<CouponRedemptionCounts>;
}

export function normalizeCouponCode(rawCode: string): string {
  return rawCode.trim().toUpperCase();
}

export function validateCouponFields(fields: {
  code: string;
  type: CouponType;
  value: number;
  minPurchase: number;
  maxDiscount: number | null;
  quota: number | null;
  perUserLimit: number;
  startsAt: Date;
  expiresAt: Date;
}): void {
  const details: Array<{ path: string; message: string }> = [];

  if (fields.code.length < 2 || fields.code.length > 50) {
    details.push({
      path: "body.code",
      message: "Coupon code must be between 2 and 50 characters",
    });
  } else if (!/^[A-Z0-9_-]+$/.test(fields.code)) {
    details.push({
      path: "body.code",
      message:
        "Coupon code may only contain uppercase letters, numbers, '-' and '_'",
    });
  }

  if (!Number.isSafeInteger(fields.value)) {
    details.push({
      path: "body.value",
      message: "Coupon value must be an integer",
    });
  } else if (
    fields.type === "percent" &&
    (fields.value < 1 || fields.value > 100)
  ) {
    details.push({
      path: "body.value",
      message: "Percent coupon value must be between 1 and 100",
    });
  } else if (fields.type === "fixed" && fields.value < 1) {
    details.push({
      path: "body.value",
      message: "Fixed coupon value must be >= 1",
    });
  }

  if (!Number.isSafeInteger(fields.minPurchase) || fields.minPurchase < 0) {
    details.push({
      path: "body.min_purchase",
      message: "min_purchase must be an integer >= 0",
    });
  }

  if (
    fields.maxDiscount !== null &&
    (!Number.isSafeInteger(fields.maxDiscount) || fields.maxDiscount < 0)
  ) {
    details.push({
      path: "body.max_discount",
      message: "max_discount must be an integer >= 0",
    });
  }

  if (
    fields.quota !== null &&
    (!Number.isSafeInteger(fields.quota) || fields.quota < 1)
  ) {
    details.push({
      path: "body.quota",
      message: "quota must be an integer >= 1",
    });
  }

  if (!Number.isSafeInteger(fields.perUserLimit) || fields.perUserLimit < 1) {
    details.push({
      path: "body.per_user_limit",
      message: "per_user_limit must be an integer >= 1",
    });
  }

  if (Number.isNaN(fields.startsAt.getTime())) {
    details.push({
      path: "body.starts_at",
      message: "starts_at must be a valid ISO timestamp",
    });
  }

  if (Number.isNaN(fields.expiresAt.getTime())) {
    details.push({
      path: "body.expires_at",
      message: "expires_at must be a valid ISO timestamp",
    });
  }

  if (
    !Number.isNaN(fields.startsAt.getTime()) &&
    !Number.isNaN(fields.expiresAt.getTime()) &&
    fields.expiresAt.getTime() <= fields.startsAt.getTime()
  ) {
    details.push({
      path: "body.expires_at",
      message: "expires_at must be strictly after starts_at",
    });
  }

  if (details.length > 0) {
    throw new ValidationAppError("Request validation failed", { details });
  }
}

export function evaluateCouponForSubtotal(params: {
  coupon: CouponRecord | null;
  subtotal: number;
  counts: CouponRedemptionCounts;
  now?: Date;
}): EvaluatedCouponDiscount {
  const { coupon, subtotal, counts } = params;
  const now = params.now ?? new Date();

  if (!coupon) {
    throw new CouponInvalidError("Coupon code is invalid");
  }

  if (!coupon.active) {
    throw new CouponInvalidError("Coupon is inactive");
  }

  if (now.getTime() < coupon.startsAt.getTime()) {
    throw new CouponInvalidError("Coupon is not active yet");
  }

  if (now.getTime() > coupon.expiresAt.getTime()) {
    throw new CouponInvalidError("Coupon has expired");
  }

  if (subtotal <= 0) {
    throw new CouponInvalidError(
      "Cannot apply coupon to a zero-subtotal order",
    );
  }

  if (subtotal < coupon.minPurchase) {
    throw new CouponInvalidError(
      `Minimum purchase of ${coupon.minPurchase} IDR is required for this coupon`,
    );
  }

  if (coupon.quota !== null && counts.totalRedemptions >= coupon.quota) {
    throw new CouponInvalidError("Coupon quota has been exhausted");
  }

  if (counts.userRedemptions >= coupon.perUserLimit) {
    throw new CouponInvalidError("Coupon per-user limit reached");
  }

  let discount = 0;
  if (coupon.type === "percent") {
    const rawDiscount = Math.floor((subtotal * coupon.value) / 100);
    const capped =
      coupon.maxDiscount !== null
        ? Math.min(rawDiscount, coupon.maxDiscount)
        : rawDiscount;
    discount = Math.min(subtotal, Math.max(0, capped));
  } else {
    discount = Math.min(subtotal, Math.max(0, coupon.value));
  }

  return {
    coupon,
    discount,
    finalTotal: Math.max(0, subtotal - discount),
  };
}

export function toPublicCoupon(coupon: CouponRecord): PublicCoupon {
  return {
    id: coupon.id,
    code: coupon.code,
    type: coupon.type,
    value: coupon.value,
    min_purchase: coupon.minPurchase,
    max_discount: coupon.maxDiscount,
    quota: coupon.quota,
    per_user_limit: coupon.perUserLimit,
    starts_at: coupon.startsAt.toISOString(),
    expires_at: coupon.expiresAt.toISOString(),
    active: coupon.active,
    created_by: coupon.createdBy,
    created_at: coupon.createdAt.toISOString(),
    updated_at: coupon.updatedAt.toISOString(),
  };
}

function mapCouponRow(row: typeof coupons.$inferSelect): CouponRecord {
  return {
    id: row.id,
    code: row.code,
    type: row.type,
    value: row.value,
    minPurchase: row.minPurchase,
    maxDiscount: row.maxDiscount,
    quota: row.quota,
    perUserLimit: row.perUserLimit,
    startsAt: row.startsAt,
    expiresAt: row.expiresAt,
    active: row.active,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class MySqlCouponRepository implements CouponRepository {
  constructor(private readonly db: Database) {}

  async list(
    query: CouponListQuery,
  ): Promise<{ items: CouponRecord[]; total: number; meta: PaginationMeta }> {
    const offset = (query.page - 1) * query.limit;
    const [countRow] = await this.db.select({ total: count() }).from(coupons);
    const total = Number(countRow?.total ?? 0);

    const rows = await this.db
      .select()
      .from(coupons)
      .orderBy(desc(coupons.id))
      .limit(query.limit)
      .offset(offset);

    return {
      items: rows.map(mapCouponRow),
      total,
      meta: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async findById(id: number): Promise<CouponRecord | null> {
    const [row] = await this.db
      .select()
      .from(coupons)
      .where(eq(coupons.id, id))
      .limit(1);
    return row ? mapCouponRow(row) : null;
  }

  async findByCode(code: string): Promise<CouponRecord | null> {
    const normalized = normalizeCouponCode(code);
    const [row] = await this.db
      .select()
      .from(coupons)
      .where(eq(coupons.code, normalized))
      .limit(1);
    return row ? mapCouponRow(row) : null;
  }

  async create(input: CreateCouponInput): Promise<CouponRecord> {
    const normalizedCode = normalizeCouponCode(input.code);
    const minPurchase = input.minPurchase ?? 0;
    const maxDiscount = input.maxDiscount ?? null;
    const quota = input.quota ?? null;
    const perUserLimit = input.perUserLimit ?? 1;

    validateCouponFields({
      code: normalizedCode,
      type: input.type,
      value: input.value,
      minPurchase,
      maxDiscount,
      quota,
      perUserLimit,
      startsAt: input.startsAt,
      expiresAt: input.expiresAt,
    });

    try {
      const [inserted] = await this.db.insert(coupons).values({
        code: normalizedCode,
        type: input.type,
        value: input.value,
        minPurchase,
        maxDiscount,
        quota,
        perUserLimit,
        startsAt: input.startsAt,
        expiresAt: input.expiresAt,
        active: input.active ?? true,
        createdBy: input.createdBy ?? null,
      });

      const created = await this.findById(Number(inserted.insertId));
      if (!created) {
        throw new Error("Inserted coupon row could not be loaded");
      }
      return created;
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictError("Coupon code already exists");
      }
      throw error;
    }
  }

  async update(id: number, input: UpdateCouponInput): Promise<CouponRecord> {
    const existing = await this.findById(id);
    if (!existing) {
      throw new NotFoundAppError("Coupon not found");
    }

    const nextCode =
      input.code !== undefined
        ? normalizeCouponCode(input.code)
        : existing.code;
    const nextType = input.type ?? existing.type;
    const nextValue = input.value ?? existing.value;
    const nextMinPurchase = input.minPurchase ?? existing.minPurchase;
    const nextMaxDiscount =
      input.maxDiscount !== undefined
        ? input.maxDiscount
        : existing.maxDiscount;
    const nextQuota = input.quota !== undefined ? input.quota : existing.quota;
    const nextPerUserLimit = input.perUserLimit ?? existing.perUserLimit;
    const nextStartsAt = input.startsAt ?? existing.startsAt;
    const nextExpiresAt = input.expiresAt ?? existing.expiresAt;
    const nextActive = input.active ?? existing.active;

    validateCouponFields({
      code: nextCode,
      type: nextType,
      value: nextValue,
      minPurchase: nextMinPurchase,
      maxDiscount: nextMaxDiscount,
      quota: nextQuota,
      perUserLimit: nextPerUserLimit,
      startsAt: nextStartsAt,
      expiresAt: nextExpiresAt,
    });

    try {
      await this.db
        .update(coupons)
        .set({
          code: nextCode,
          type: nextType,
          value: nextValue,
          minPurchase: nextMinPurchase,
          maxDiscount: nextMaxDiscount,
          quota: nextQuota,
          perUserLimit: nextPerUserLimit,
          startsAt: nextStartsAt,
          expiresAt: nextExpiresAt,
          active: nextActive,
        })
        .where(eq(coupons.id, id));
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictError("Coupon code already exists");
      }
      throw error;
    }

    const updated = await this.findById(id);
    if (!updated) {
      throw new NotFoundAppError("Coupon not found");
    }
    return updated;
  }

  async deactivate(id: number): Promise<void> {
    const existing = await this.findById(id);
    if (!existing) {
      throw new NotFoundAppError("Coupon not found");
    }

    await this.db
      .update(coupons)
      .set({ active: false })
      .where(eq(coupons.id, id));
  }

  async countRedemptions(
    couponId: number,
    userId: number,
  ): Promise<CouponRedemptionCounts> {
    const [[totalRow], [userRow]] = await Promise.all([
      this.db
        .select({ total: count() })
        .from(couponRedemptions)
        .where(eq(couponRedemptions.couponId, couponId)),
      this.db
        .select({ total: count() })
        .from(couponRedemptions)
        .where(
          and(
            eq(couponRedemptions.couponId, couponId),
            eq(couponRedemptions.userId, userId),
          ),
        ),
    ]);

    return {
      totalRedemptions: Number(totalRow?.total ?? 0),
      userRedemptions: Number(userRow?.total ?? 0),
    };
  }
}

interface MemoryRedemption {
  couponId: number;
  userId: number;
  orderId: number;
  discount: number;
}

/**
 * In-memory CouponRepository for deterministic unit tests.
 */
export class MemoryCouponRepository implements CouponRepository {
  private nextId = 1;
  private readonly items = new Map<number, CouponRecord>();
  private readonly redemptions: MemoryRedemption[] = [];

  recordRedemption(redemption: MemoryRedemption): void {
    this.redemptions.push(redemption);
  }

  async list(
    query: CouponListQuery,
  ): Promise<{ items: CouponRecord[]; total: number; meta: PaginationMeta }> {
    const all = Array.from(this.items.values()).sort((a, b) => b.id - a.id);
    const offset = (query.page - 1) * query.limit;
    const paged = all.slice(offset, offset + query.limit);

    return {
      items: paged,
      total: all.length,
      meta: buildPaginationMeta(query.page, query.limit, all.length),
    };
  }

  async findById(id: number): Promise<CouponRecord | null> {
    return this.items.get(id) ?? null;
  }

  async findByCode(code: string): Promise<CouponRecord | null> {
    const normalized = normalizeCouponCode(code);
    for (const item of this.items.values()) {
      if (item.code === normalized) {
        return item;
      }
    }
    return null;
  }

  async create(input: CreateCouponInput): Promise<CouponRecord> {
    const normalizedCode = normalizeCouponCode(input.code);
    const minPurchase = input.minPurchase ?? 0;
    const maxDiscount = input.maxDiscount ?? null;
    const quota = input.quota ?? null;
    const perUserLimit = input.perUserLimit ?? 1;

    validateCouponFields({
      code: normalizedCode,
      type: input.type,
      value: input.value,
      minPurchase,
      maxDiscount,
      quota,
      perUserLimit,
      startsAt: input.startsAt,
      expiresAt: input.expiresAt,
    });

    if (await this.findByCode(normalizedCode)) {
      throw new ConflictError("Coupon code already exists");
    }

    const now = new Date();
    const record: CouponRecord = {
      id: this.nextId++,
      code: normalizedCode,
      type: input.type,
      value: input.value,
      minPurchase,
      maxDiscount,
      quota,
      perUserLimit,
      startsAt: input.startsAt,
      expiresAt: input.expiresAt,
      active: input.active ?? true,
      createdBy: input.createdBy ?? null,
      createdAt: now,
      updatedAt: now,
    };

    this.items.set(record.id, record);
    return record;
  }

  async update(id: number, input: UpdateCouponInput): Promise<CouponRecord> {
    const existing = this.items.get(id);
    if (!existing) {
      throw new NotFoundAppError("Coupon not found");
    }

    const nextCode =
      input.code !== undefined
        ? normalizeCouponCode(input.code)
        : existing.code;
    const nextType = input.type ?? existing.type;
    const nextValue = input.value ?? existing.value;
    const nextMinPurchase = input.minPurchase ?? existing.minPurchase;
    const nextMaxDiscount =
      input.maxDiscount !== undefined
        ? input.maxDiscount
        : existing.maxDiscount;
    const nextQuota = input.quota !== undefined ? input.quota : existing.quota;
    const nextPerUserLimit = input.perUserLimit ?? existing.perUserLimit;
    const nextStartsAt = input.startsAt ?? existing.startsAt;
    const nextExpiresAt = input.expiresAt ?? existing.expiresAt;
    const nextActive = input.active ?? existing.active;

    validateCouponFields({
      code: nextCode,
      type: nextType,
      value: nextValue,
      minPurchase: nextMinPurchase,
      maxDiscount: nextMaxDiscount,
      quota: nextQuota,
      perUserLimit: nextPerUserLimit,
      startsAt: nextStartsAt,
      expiresAt: nextExpiresAt,
    });

    const colliding = await this.findByCode(nextCode);
    if (colliding && colliding.id !== id) {
      throw new ConflictError("Coupon code already exists");
    }

    const updated: CouponRecord = {
      ...existing,
      code: nextCode,
      type: nextType,
      value: nextValue,
      minPurchase: nextMinPurchase,
      maxDiscount: nextMaxDiscount,
      quota: nextQuota,
      perUserLimit: nextPerUserLimit,
      startsAt: nextStartsAt,
      expiresAt: nextExpiresAt,
      active: nextActive,
      updatedAt: new Date(),
    };
    this.items.set(id, updated);
    return updated;
  }

  async deactivate(id: number): Promise<void> {
    const existing = this.items.get(id);
    if (!existing) {
      throw new NotFoundAppError("Coupon not found");
    }
    this.items.set(id, {
      ...existing,
      active: false,
      updatedAt: new Date(),
    });
  }

  async countRedemptions(
    couponId: number,
    userId: number,
  ): Promise<CouponRedemptionCounts> {
    let totalRedemptions = 0;
    let userRedemptions = 0;
    for (const r of this.redemptions) {
      if (r.couponId === couponId) {
        totalRedemptions++;
        if (r.userId === userId) {
          userRedemptions++;
        }
      }
    }
    return { totalRedemptions, userRedemptions };
  }
}
