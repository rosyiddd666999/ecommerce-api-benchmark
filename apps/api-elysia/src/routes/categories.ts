import { Elysia, t } from "elysia";
import { createAuthGuards } from "../auth/guards";
import type { JwtService } from "../auth/jwt";
import type { ProductCache } from "../cache/product-cache";
import {
  type CategoryRepository,
  toPublicCategory,
} from "../catalog/category-repository";
import { NotFoundAppError, ValidationAppError } from "../errors/app-error";
import type { UserRepository } from "../users/repository";

export interface CategoriesRoutesDeps {
  categories: CategoryRepository;
  productCache?: ProductCache;
  users: UserRepository;
  jwt: JwtService;
  publicAssetBaseUrl: string;
}

export const CategorySchema = t.Object({
  id: t.Number(),
  name: t.String(),
  slug: t.String(),
  image_url: t.Nullable(t.String()),
  created_at: t.String(),
  updated_at: t.String(),
});

const PositiveIntIdParam = t.Object({
  id: t.Numeric({ minimum: 1 }),
});

function assertPositiveIntegerId(id: number): void {
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new ValidationAppError("Request validation failed", {
      details: [{ path: "params.id", message: "Invalid positive integer ID" }],
    });
  }
}

export function createCategoriesRoutesPlugin(deps: CategoriesRoutesDeps) {
  const guards = createAuthGuards({
    jwt: deps.jwt,
    userLookup: deps.users,
  });

  const publicRoutes = new Elysia({
    name: "categories-public-routes",
    prefix: "/categories",
  })
    .get(
      "/",
      async () => {
        const items = await deps.categories.list();
        return {
          data: items.map((item) =>
            toPublicCategory(item, deps.publicAssetBaseUrl),
          ),
        };
      },
      {
        response: {
          200: t.Object({
            data: t.Array(CategorySchema),
          }),
        },
        detail: {
          tags: ["Categories"],
          summary: "List all product categories",
        },
      },
    )
    .get(
      "/:id",
      async ({ params }) => {
        assertPositiveIntegerId(params.id);
        const category = await deps.categories.findById(params.id);
        if (!category) {
          throw new NotFoundAppError("Category not found");
        }
        return {
          data: toPublicCategory(category, deps.publicAssetBaseUrl),
        };
      },
      {
        params: PositiveIntIdParam,
        response: {
          200: t.Object({
            data: CategorySchema,
          }),
        },
        detail: {
          tags: ["Categories"],
          summary: "Get a category by ID",
        },
      },
    );

  const adminRoutes = new Elysia({
    name: "categories-admin-routes",
    prefix: "/categories",
  })
    .use(guards.requireRole("admin"))
    .post(
      "/",
      async ({ body, set }) => {
        if (body.name.trim().length < 2) {
          throw new ValidationAppError("Request validation failed", {
            details: [
              {
                path: "body.name",
                message: "Category name must be at least 2 characters",
              },
            ],
          });
        }

        const created = await deps.categories.create({
          name: body.name,
          imageKey: body.image_key,
        });
        await deps.productCache?.invalidateAllCatalog();
        set.status = 201;

        return {
          data: toPublicCategory(created, deps.publicAssetBaseUrl),
        };
      },
      {
        body: t.Object(
          {
            name: t.String({ minLength: 2, maxLength: 100 }),
            image_key: t.Optional(t.Nullable(t.String({ maxLength: 500 }))),
          },
          { additionalProperties: false },
        ),
        response: {
          201: t.Object({
            data: CategorySchema,
          }),
        },
        detail: {
          tags: ["Categories"],
          summary: "Create a category (admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .patch(
      "/:id",
      async ({ params, body }) => {
        assertPositiveIntegerId(params.id);
        if (body.name !== undefined && body.name.trim().length < 2) {
          throw new ValidationAppError("Request validation failed", {
            details: [
              {
                path: "body.name",
                message: "Category name must be at least 2 characters",
              },
            ],
          });
        }

        const updated = await deps.categories.update(params.id, {
          name: body.name,
          imageKey: body.image_key,
        });
        await deps.productCache?.invalidateAllCatalog();

        return {
          data: toPublicCategory(updated, deps.publicAssetBaseUrl),
        };
      },
      {
        params: PositiveIntIdParam,
        body: t.Object(
          {
            name: t.Optional(t.String({ minLength: 2, maxLength: 100 })),
            image_key: t.Optional(t.Nullable(t.String({ maxLength: 500 }))),
          },
          { additionalProperties: false },
        ),
        response: {
          200: t.Object({
            data: CategorySchema,
          }),
        },
        detail: {
          tags: ["Categories"],
          summary: "Update a category (admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .delete(
      "/:id",
      async ({ params, set }) => {
        assertPositiveIntegerId(params.id);
        await deps.categories.delete(params.id);
        await deps.productCache?.invalidateAllCatalog();
        set.status = 204;
      },
      {
        params: PositiveIntIdParam,
        detail: {
          tags: ["Categories"],
          summary: "Delete an unreferenced category (admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    );

  return new Elysia({ name: "categories-routes" })
    .use(publicRoutes)
    .use(adminRoutes);
}
