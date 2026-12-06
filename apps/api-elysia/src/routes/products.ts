import { Elysia, t } from "elysia";
import { createAuthGuards, extractBearerToken } from "../auth/guards";
import type { JwtService } from "../auth/jwt";
import type { ProductCache } from "../cache/product-cache";
import {
  ALLOWED_PRODUCT_SORTS,
  buildPaginationMeta,
  type ProductListQuery,
  type ProductRepository,
  type ProductSort,
  toPublicProduct,
} from "../catalog/product-repository";
import {
  NotFoundAppError,
  ServiceUnavailableError,
  ValidationAppError,
} from "../errors/app-error";
import {
  buildProductImageObjectKey,
  type MediaStorage,
  PRESIGN_EXPIRES_IN_SECONDS,
} from "../media/storage";
import type { UserRepository } from "../users/repository";

export interface ProductsRoutesDeps {
  products: ProductRepository;
  productCache?: ProductCache;
  mediaStorage?: MediaStorage;
  users: UserRepository;
  jwt: JwtService;
  publicAssetBaseUrl: string;
}

export const ProductEmbeddedCategorySchema = t.Object({
  id: t.Number(),
  name: t.String(),
  slug: t.String(),
});

export const ProductSchema = t.Object({
  id: t.Number(),
  title: t.String(),
  slug: t.String(),
  description: t.String(),
  price: t.Number(),
  price_after_discount: t.Nullable(t.Number()),
  quantity: t.Number(),
  sold: t.Number(),
  colors: t.Array(t.String()),
  category_id: t.Number(),
  category: ProductEmbeddedCategorySchema,
  image_cover_url: t.Nullable(t.String()),
  images: t.Array(t.String()),
  ratings_average: t.Nullable(t.Number()),
  ratings_quantity: t.Number(),
  active: t.Boolean(),
  created_at: t.String(),
  updated_at: t.String(),
});

export const PaginationMetaSchema = t.Object({
  page: t.Number(),
  limit: t.Number(),
  total: t.Number(),
  total_pages: t.Number(),
});

const PositiveIntIdParam = t.Object({
  id: t.Numeric({ minimum: 1 }),
});

function assertInteger(value: number, path: string, min: number): void {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new ValidationAppError("Request validation failed", {
      details: [{ path, message: `Expected an integer >= ${min}` }],
    });
  }
}

async function isAdminCaller(
  request: Request,
  deps: Pick<ProductsRoutesDeps, "jwt" | "users">,
): Promise<boolean> {
  const token = extractBearerToken(request);
  if (!token) {
    return false;
  }

  try {
    const claims = await deps.jwt.verifyAccessToken(token);
    const user = await deps.users.findById(claims.userId);
    return Boolean(user?.active && user.role === "admin");
  } catch {
    return false;
  }
}

export function createProductsRoutesPlugin(deps: ProductsRoutesDeps) {
  const guards = createAuthGuards({
    jwt: deps.jwt,
    userLookup: deps.users,
  });

  const publicRoutes = new Elysia({
    name: "products-public-routes",
    prefix: "/products",
  })
    .get(
      "/",
      async ({ query }) => {
        const page = query.page ?? 1;
        const limit = query.limit ?? 20;
        const sort: ProductSort = query.sort ?? "-created_at";

        assertInteger(page, "query.page", 1);
        assertInteger(limit, "query.limit", 1);
        if (query.category_id !== undefined) {
          assertInteger(query.category_id, "query.category_id", 1);
        }
        if (query.min_price !== undefined) {
          assertInteger(query.min_price, "query.min_price", 0);
        }
        if (query.max_price !== undefined) {
          assertInteger(query.max_price, "query.max_price", 0);
        }
        if (
          query.min_price !== undefined &&
          query.max_price !== undefined &&
          query.max_price < query.min_price
        ) {
          throw new ValidationAppError("Request validation failed", {
            details: [
              {
                path: "query.max_price",
                message: "max_price must be greater than or equal to min_price",
              },
            ],
          });
        }

        const listQuery: ProductListQuery = {
          page,
          limit,
          sort,
          categoryId: query.category_id,
          minPrice: query.min_price,
          maxPrice: query.max_price,
          q: query.q,
        };

        const cached = await deps.productCache?.getList(listQuery);
        if (cached) {
          return cached;
        }

        const { items, total } = await deps.products.list(listQuery);
        const payload = {
          data: items.map((item) =>
            toPublicProduct(item, deps.publicAssetBaseUrl),
          ),
          meta: buildPaginationMeta(page, limit, total),
        };

        await deps.productCache?.setList(listQuery, payload);
        return payload;
      },
      {
        query: t.Object({
          page: t.Optional(t.Numeric({ minimum: 1 })),
          limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
          sort: t.Optional(
            t.Union(ALLOWED_PRODUCT_SORTS.map((value) => t.Literal(value))),
          ),
          category_id: t.Optional(t.Numeric({ minimum: 1 })),
          min_price: t.Optional(t.Numeric({ minimum: 0 })),
          max_price: t.Optional(t.Numeric({ minimum: 0 })),
          q: t.Optional(t.String({ maxLength: 200 })),
        }),
        response: {
          200: t.Object({
            data: t.Array(ProductSchema),
            meta: PaginationMetaSchema,
          }),
        },
        detail: {
          tags: ["Products"],
          summary: "List active products with pagination, filtering, and sort",
        },
      },
    )
    .get(
      "/:id",
      async ({ params, request }) => {
        assertInteger(params.id, "params.id", 1);
        const includeInactive = await isAdminCaller(request, deps);

        if (!includeInactive) {
          const cached = await deps.productCache?.getDetail(params.id);
          if (cached) {
            return { data: cached };
          }
        }

        const product = await deps.products.findById(params.id, {
          includeInactive,
        });
        if (!product) {
          throw new NotFoundAppError("Product not found");
        }

        const publicProduct = toPublicProduct(product, deps.publicAssetBaseUrl);
        if (publicProduct.active) {
          await deps.productCache?.setDetail(publicProduct);
        }

        return {
          data: publicProduct,
        };
      },
      {
        params: PositiveIntIdParam,
        response: {
          200: t.Object({
            data: ProductSchema,
          }),
        },
        detail: {
          tags: ["Products"],
          summary: "Get product details by ID",
        },
      },
    );

  const adminRoutes = new Elysia({
    name: "products-admin-routes",
    prefix: "/products",
  })
    .use(guards.requireRole("admin"))
    .post(
      "/",
      async ({ body, set }) => {
        if (body.title.trim().length < 3) {
          throw new ValidationAppError("Request validation failed", {
            details: [
              {
                path: "body.title",
                message: "Title must be at least 3 characters",
              },
            ],
          });
        }
        if (body.description.trim().length < 20) {
          throw new ValidationAppError("Request validation failed", {
            details: [
              {
                path: "body.description",
                message: "Description must be at least 20 characters",
              },
            ],
          });
        }

        const created = await deps.products.create({
          title: body.title,
          description: body.description,
          price: body.price,
          priceAfterDiscount: body.price_after_discount,
          quantity: body.quantity,
          categoryId: body.category_id,
          colors: body.colors,
          active: body.active,
        });
        await deps.productCache?.invalidateAllLists();
        set.status = 201;

        return {
          data: toPublicProduct(created, deps.publicAssetBaseUrl),
        };
      },
      {
        body: t.Object(
          {
            title: t.String({ minLength: 3, maxLength: 200 }),
            description: t.String({ minLength: 20, maxLength: 5000 }),
            price: t.Integer({ minimum: 0, maximum: 200_000_000 }),
            price_after_discount: t.Optional(
              t.Nullable(t.Integer({ minimum: 0, maximum: 200_000_000 })),
            ),
            quantity: t.Integer({ minimum: 0 }),
            category_id: t.Integer({ minimum: 1 }),
            colors: t.Optional(
              t.Array(t.String({ minLength: 1, maxLength: 40 })),
            ),
            active: t.Optional(t.Boolean()),
          },
          { additionalProperties: false },
        ),
        response: {
          201: t.Object({
            data: ProductSchema,
          }),
        },
        detail: {
          tags: ["Products"],
          summary: "Create a product (admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .patch(
      "/:id",
      async ({ params, body }) => {
        assertInteger(params.id, "params.id", 1);
        if (body.title !== undefined && body.title.trim().length < 3) {
          throw new ValidationAppError("Request validation failed", {
            details: [
              {
                path: "body.title",
                message: "Title must be at least 3 characters",
              },
            ],
          });
        }
        if (
          body.description !== undefined &&
          body.description.trim().length < 20
        ) {
          throw new ValidationAppError("Request validation failed", {
            details: [
              {
                path: "body.description",
                message: "Description must be at least 20 characters",
              },
            ],
          });
        }

        const updated = await deps.products.update(params.id, {
          title: body.title,
          description: body.description,
          price: body.price,
          priceAfterDiscount: body.price_after_discount,
          quantity: body.quantity,
          categoryId: body.category_id,
          colors: body.colors,
          active: body.active,
        });
        await deps.productCache?.invalidateProduct(params.id);

        return {
          data: toPublicProduct(updated, deps.publicAssetBaseUrl),
        };
      },
      {
        params: PositiveIntIdParam,
        body: t.Object(
          {
            title: t.Optional(t.String({ minLength: 3, maxLength: 200 })),
            description: t.Optional(
              t.String({ minLength: 20, maxLength: 5000 }),
            ),
            price: t.Optional(t.Integer({ minimum: 0, maximum: 200_000_000 })),
            price_after_discount: t.Optional(
              t.Nullable(t.Integer({ minimum: 0, maximum: 200_000_000 })),
            ),
            quantity: t.Optional(t.Integer({ minimum: 0 })),
            category_id: t.Optional(t.Integer({ minimum: 1 })),
            colors: t.Optional(
              t.Array(t.String({ minLength: 1, maxLength: 40 })),
            ),
            active: t.Optional(t.Boolean()),
          },
          { additionalProperties: false },
        ),
        response: {
          200: t.Object({
            data: ProductSchema,
          }),
        },
        detail: {
          tags: ["Products"],
          summary: "Update a product (admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .delete(
      "/:id",
      async ({ params, set }) => {
        assertInteger(params.id, "params.id", 1);
        await deps.products.softDelete(params.id);
        await deps.productCache?.invalidateProduct(params.id);
        set.status = 204;
      },
      {
        params: PositiveIntIdParam,
        detail: {
          tags: ["Products"],
          summary: "Soft-delete (deactivate) a product (admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .post(
      "/:id/images/presign",
      async ({ params, body }) => {
        assertInteger(params.id, "params.id", 1);
        if (!deps.mediaStorage) {
          throw new ServiceUnavailableError(
            "Media storage service is not configured",
          );
        }

        const existing = await deps.products.findById(params.id, {
          includeInactive: true,
        });
        if (!existing) {
          throw new NotFoundAppError("Product not found");
        }

        const objectKey = buildProductImageObjectKey(
          params.id,
          body.content_type,
          body.file_name,
        );
        const uploadUrl = await deps.mediaStorage.presignPutObject({
          objectKey,
          contentType: body.content_type,
          expiresInSeconds: PRESIGN_EXPIRES_IN_SECONDS,
        });

        return {
          data: {
            upload_url: uploadUrl,
            object_key: objectKey,
            expires_in: PRESIGN_EXPIRES_IN_SECONDS,
            method: "PUT" as const,
          },
        };
      },
      {
        params: PositiveIntIdParam,
        body: t.Object(
          {
            content_type: t.Union([
              t.Literal("image/jpeg"),
              t.Literal("image/png"),
              t.Literal("image/webp"),
            ]),
            file_name: t.String({ minLength: 1, maxLength: 255 }),
          },
          { additionalProperties: false },
        ),
        response: {
          200: t.Object({
            data: t.Object({
              upload_url: t.String(),
              object_key: t.String(),
              expires_in: t.Number(),
              method: t.Literal("PUT"),
            }),
          }),
        },
        detail: {
          tags: ["Products"],
          summary:
            "Generate a presigned PUT URL for uploading product image (admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    );

  return new Elysia({ name: "products-routes" })
    .use(publicRoutes)
    .use(adminRoutes);
}
