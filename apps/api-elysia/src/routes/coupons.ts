import { Elysia, t } from "elysia";
import { createAuthGuards } from "../auth/guards";
import type { JwtService } from "../auth/jwt";
import type { CartRepository } from "../commerce/cart-repository";
import {
  type CouponRepository,
  evaluateCouponForSubtotal,
  toPublicCoupon,
} from "../commerce/coupon-repository";
import { CouponInvalidError, ValidationAppError } from "../errors/app-error";
import type { UserRepository } from "../users/repository";
import { PaginationMetaSchema } from "./products";

export interface CouponsRoutesDeps {
  coupons: CouponRepository;
  carts: CartRepository;
  users: UserRepository;
  jwt: JwtService;
}

export const CouponSchema = t.Object({
  id: t.Number(),
  code: t.String(),
  type: t.Union([t.Literal("percent"), t.Literal("fixed")]),
  value: t.Number(),
  min_purchase: t.Number(),
  max_discount: t.Nullable(t.Number()),
  quota: t.Nullable(t.Number()),
  per_user_limit: t.Number(),
  starts_at: t.String(),
  expires_at: t.String(),
  active: t.Boolean(),
  created_by: t.Nullable(t.Number()),
  created_at: t.String(),
  updated_at: t.String(),
});

export const CouponValidationResultSchema = t.Object({
  code: t.String(),
  discount: t.Number(),
  final_total: t.Number(),
  valid: t.Literal(true),
});

const PositiveIntIdParam = t.Object({
  id: t.Numeric({ minimum: 1 }),
});

function assertPositiveInt(value: number, path: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ValidationAppError("Request validation failed", {
      details: [{ path, message: "Expected a positive integer" }],
    });
  }
}

function parseIsoTimestamp(raw: string, path: string): Date {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationAppError("Request validation failed", {
      details: [{ path, message: "Invalid ISO 8601 date string" }],
    });
  }
  return parsed;
}

export function createCouponsRoutesPlugin(deps: CouponsRoutesDeps) {
  const guards = createAuthGuards({
    jwt: deps.jwt,
    userLookup: deps.users,
  });

  const customerRoutes = new Elysia({
    name: "coupons-customer-routes",
    prefix: "/coupons",
  })
    .use(guards.requireAuth())
    .post(
      "/validate",
      async ({ auth, body }) => {
        const cart = await deps.carts.getCart(auth.userId);
        if (cart.items.length === 0) {
          throw new CouponInvalidError(
            "Cannot validate coupon on an empty cart",
          );
        }

        const coupon = await deps.coupons.findByCode(body.code);
        const counts = coupon
          ? await deps.coupons.countRedemptions(coupon.id, auth.userId)
          : { totalRedemptions: 0, userRedemptions: 0 };

        const evaluated = evaluateCouponForSubtotal({
          coupon,
          subtotal: cart.subtotal,
          counts,
        });

        return {
          data: {
            code: evaluated.coupon.code,
            discount: evaluated.discount,
            final_total: evaluated.finalTotal,
            valid: true as const,
          },
        };
      },
      {
        body: t.Object(
          {
            code: t.String({ minLength: 1, maxLength: 50 }),
          },
          { additionalProperties: false },
        ),
        response: {
          200: t.Object({
            data: CouponValidationResultSchema,
          }),
        },
        detail: {
          tags: ["Coupons"],
          summary: "Validate a coupon code against the current user's cart",
          security: [{ bearerAuth: [] }],
        },
      },
    );

  const adminRoutes = new Elysia({
    name: "coupons-admin-routes",
    prefix: "/coupons",
  })
    .use(guards.requireRole("admin"))
    .get(
      "/",
      async ({ query }) => {
        const page = query.page ?? 1;
        const limit = query.limit ?? 20;
        assertPositiveInt(page, "query.page");
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
          throw new ValidationAppError("Request validation failed", {
            details: [
              {
                path: "query.limit",
                message: "limit must be between 1 and 100",
              },
            ],
          });
        }

        const result = await deps.coupons.list({ page, limit });
        return {
          data: result.items.map(toPublicCoupon),
          meta: result.meta,
        };
      },
      {
        query: t.Object({
          page: t.Optional(t.Numeric({ minimum: 1 })),
          limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
        }),
        response: {
          200: t.Object({
            data: t.Array(CouponSchema),
            meta: PaginationMetaSchema,
          }),
        },
        detail: {
          tags: ["Coupons"],
          summary: "List all coupons (admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .post(
      "/",
      async ({ auth, body, set }) => {
        const startsAt = parseIsoTimestamp(body.starts_at, "body.starts_at");
        const expiresAt = parseIsoTimestamp(body.expires_at, "body.expires_at");

        const created = await deps.coupons.create({
          code: body.code,
          type: body.type,
          value: body.value,
          minPurchase: body.min_purchase,
          maxDiscount: body.max_discount,
          quota: body.quota,
          perUserLimit: body.per_user_limit,
          startsAt,
          expiresAt,
          active: body.active,
          createdBy: auth.userId,
        });

        set.status = 201;
        return { data: toPublicCoupon(created) };
      },
      {
        body: t.Object(
          {
            code: t.String({ minLength: 2, maxLength: 50 }),
            type: t.Union([t.Literal("percent"), t.Literal("fixed")]),
            value: t.Integer({ minimum: 1 }),
            min_purchase: t.Optional(t.Integer({ minimum: 0 })),
            max_discount: t.Optional(t.Nullable(t.Integer({ minimum: 0 }))),
            quota: t.Optional(t.Nullable(t.Integer({ minimum: 1 }))),
            per_user_limit: t.Optional(t.Integer({ minimum: 1 })),
            starts_at: t.String({ minLength: 10, maxLength: 64 }),
            expires_at: t.String({ minLength: 10, maxLength: 64 }),
            active: t.Optional(t.Boolean()),
          },
          { additionalProperties: false },
        ),
        response: {
          201: t.Object({
            data: CouponSchema,
          }),
        },
        detail: {
          tags: ["Coupons"],
          summary: "Create a discount coupon (admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .patch(
      "/:id",
      async ({ params, body }) => {
        assertPositiveInt(params.id, "params.id");

        const updated = await deps.coupons.update(params.id, {
          code: body.code,
          type: body.type,
          value: body.value,
          minPurchase: body.min_purchase,
          maxDiscount: body.max_discount,
          quota: body.quota,
          perUserLimit: body.per_user_limit,
          startsAt:
            body.starts_at !== undefined
              ? parseIsoTimestamp(body.starts_at, "body.starts_at")
              : undefined,
          expiresAt:
            body.expires_at !== undefined
              ? parseIsoTimestamp(body.expires_at, "body.expires_at")
              : undefined,
          active: body.active,
        });

        return { data: toPublicCoupon(updated) };
      },
      {
        params: PositiveIntIdParam,
        body: t.Object(
          {
            code: t.Optional(t.String({ minLength: 2, maxLength: 50 })),
            type: t.Optional(
              t.Union([t.Literal("percent"), t.Literal("fixed")]),
            ),
            value: t.Optional(t.Integer({ minimum: 1 })),
            min_purchase: t.Optional(t.Integer({ minimum: 0 })),
            max_discount: t.Optional(t.Nullable(t.Integer({ minimum: 0 }))),
            quota: t.Optional(t.Nullable(t.Integer({ minimum: 1 }))),
            per_user_limit: t.Optional(t.Integer({ minimum: 1 })),
            starts_at: t.Optional(t.String({ minLength: 10, maxLength: 64 })),
            expires_at: t.Optional(t.String({ minLength: 10, maxLength: 64 })),
            active: t.Optional(t.Boolean()),
          },
          { additionalProperties: false },
        ),
        response: {
          200: t.Object({
            data: CouponSchema,
          }),
        },
        detail: {
          tags: ["Coupons"],
          summary: "Update a coupon (admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .delete(
      "/:id",
      async ({ params, set }) => {
        assertPositiveInt(params.id, "params.id");
        await deps.coupons.deactivate(params.id);
        set.status = 204;
      },
      {
        params: PositiveIntIdParam,
        detail: {
          tags: ["Coupons"],
          summary: "Deactivate a coupon (admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    );

  return new Elysia({ name: "coupons-routes" })
    .use(customerRoutes)
    .use(adminRoutes);
}
