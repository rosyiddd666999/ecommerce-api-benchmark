import { Elysia, t } from "elysia";
import { createAuthGuards } from "../auth/guards";
import type { JwtService } from "../auth/jwt";
import type { ProductCache } from "../cache/product-cache";
import {
  type ReviewRepository,
  toPublicReview,
} from "../commerce/review-repository";
import { ValidationAppError } from "../errors/app-error";
import type { UserRepository } from "../users/repository";
import { PaginationMetaSchema } from "./products";

export interface ReviewsRoutesDeps {
  reviews: ReviewRepository;
  productCache?: ProductCache;
  users: UserRepository;
  jwt: JwtService;
}

export const ReviewSchema = t.Object({
  id: t.Number(),
  product_id: t.Number(),
  user_id: t.Number(),
  user_name: t.String(),
  order_item_id: t.Number(),
  rating: t.Number(),
  comment: t.Nullable(t.String()),
  created_at: t.String(),
  updated_at: t.String(),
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

export function createReviewsRoutesPlugin(deps: ReviewsRoutesDeps) {
  const guards = createAuthGuards({
    jwt: deps.jwt,
    userLookup: deps.users,
  });

  const publicProductReviews = new Elysia({
    name: "product-reviews-public-routes",
    prefix: "/products",
  }).get(
    "/:id/reviews",
    async ({ params, query }) => {
      assertPositiveInt(params.id, "params.id");
      const page = query.page ?? 1;
      const limit = query.limit ?? 20;
      assertPositiveInt(page, "query.page");
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new ValidationAppError("Request validation failed", {
          details: [
            { path: "query.limit", message: "limit must be between 1 and 100" },
          ],
        });
      }

      const result = await deps.reviews.listByProduct(params.id, {
        page,
        limit,
      });

      return {
        data: result.items.map(toPublicReview),
        meta: result.meta,
      };
    },
    {
      params: PositiveIntIdParam,
      query: t.Object({
        page: t.Optional(t.Numeric({ minimum: 1 })),
        limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
      }),
      response: {
        200: t.Object({
          data: t.Array(ReviewSchema),
          meta: PaginationMetaSchema,
        }),
      },
      detail: {
        tags: ["Reviews"],
        summary: "List reviews for a product",
      },
    },
  );

  const authProductReviews = new Elysia({
    name: "product-reviews-auth-routes",
    prefix: "/products",
  })
    .use(guards.requireAuth())
    .post(
      "/:id/reviews",
      async ({ auth, params, body, set }) => {
        assertPositiveInt(params.id, "params.id");
        assertPositiveInt(body.order_item_id, "body.order_item_id");

        const created = await deps.reviews.create({
          productId: params.id,
          userId: auth.userId,
          orderItemId: body.order_item_id,
          rating: body.rating,
          comment: body.comment,
        });

        await deps.productCache?.invalidateProduct(params.id);
        set.status = 201;

        return { data: toPublicReview(created) };
      },
      {
        params: PositiveIntIdParam,
        body: t.Object(
          {
            order_item_id: t.Integer({ minimum: 1 }),
            rating: t.Integer({ minimum: 1, maximum: 5 }),
            comment: t.Optional(t.Nullable(t.String({ maxLength: 2000 }))),
          },
          { additionalProperties: false },
        ),
        response: {
          201: t.Object({
            data: ReviewSchema,
          }),
        },
        detail: {
          tags: ["Reviews"],
          summary: "Create a verified purchase review for a delivered item",
          security: [{ bearerAuth: [] }],
        },
      },
    );

  const reviewItemRoutes = new Elysia({
    name: "review-item-routes",
    prefix: "/reviews",
  })
    .use(guards.requireAuth())
    .patch(
      "/:id",
      async ({ auth, params, body }) => {
        assertPositiveInt(params.id, "params.id");
        if (body.rating === undefined && body.comment === undefined) {
          throw new ValidationAppError("Request validation failed", {
            details: [
              {
                path: "body",
                message: "At least one of rating or comment must be provided",
              },
            ],
          });
        }

        const updated = await deps.reviews.update(params.id, auth.userId, {
          rating: body.rating,
          comment: body.comment,
        });

        await deps.productCache?.invalidateProduct(updated.productId);
        return { data: toPublicReview(updated) };
      },
      {
        params: PositiveIntIdParam,
        body: t.Object(
          {
            rating: t.Optional(t.Integer({ minimum: 1, maximum: 5 })),
            comment: t.Optional(t.Nullable(t.String({ maxLength: 2000 }))),
          },
          { additionalProperties: false },
        ),
        response: {
          200: t.Object({
            data: ReviewSchema,
          }),
        },
        detail: {
          tags: ["Reviews"],
          summary: "Update own review",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .delete(
      "/:id",
      async ({ auth, params, set }) => {
        assertPositiveInt(params.id, "params.id");
        const removed = await deps.reviews.delete(params.id, {
          userId: auth.userId,
          role: auth.role,
        });

        await deps.productCache?.invalidateProduct(removed.productId);
        set.status = 204;
      },
      {
        params: PositiveIntIdParam,
        detail: {
          tags: ["Reviews"],
          summary: "Delete a review (owner or admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    );

  return new Elysia({ name: "reviews-routes" })
    .use(publicProductReviews)
    .use(authProductReviews)
    .use(reviewItemRoutes);
}
