import { Elysia, t } from "elysia";
import { createAuthGuards } from "../auth/guards";
import type { JwtService } from "../auth/jwt";
import { type CartRepository, toPublicCart } from "../commerce/cart-repository";
import { ValidationAppError } from "../errors/app-error";
import type { UserRepository } from "../users/repository";

export interface CartRoutesDeps {
  carts: CartRepository;
  users: UserRepository;
  jwt: JwtService;
}

export const CartItemSchema = t.Object({
  id: t.Number(),
  product_id: t.Number(),
  title: t.String(),
  quantity: t.Number(),
  color: t.Nullable(t.String()),
  unit_price: t.Number(),
  line_total: t.Number(),
  available_stock: t.Number(),
});

export const CartSchema = t.Object({
  id: t.Number(),
  items: t.Array(CartItemSchema),
  subtotal: t.Number(),
  total_items: t.Number(),
});

const PositiveIntIdParam = t.Object({
  id: t.Numeric({ minimum: 1 }),
});

function assertPositiveIntegerId(value: number, path = "params.id"): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ValidationAppError("Request validation failed", {
      details: [{ path, message: "Expected a positive integer" }],
    });
  }
}

export function createCartRoutesPlugin(deps: CartRoutesDeps) {
  const guards = createAuthGuards({
    jwt: deps.jwt,
    userLookup: deps.users,
  });

  return new Elysia({ name: "cart-routes", prefix: "/cart" })
    .use(guards.requireAuth())
    .get(
      "/",
      async ({ auth }) => {
        const cart = await deps.carts.getCart(auth.userId);
        return { data: toPublicCart(cart) };
      },
      {
        response: {
          200: t.Object({
            data: CartSchema,
          }),
        },
        detail: {
          tags: ["Cart"],
          summary: "Get current authenticated user's cart",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .post(
      "/items",
      async ({ auth, body }) => {
        assertPositiveIntegerId(body.product_id, "body.product_id");
        assertPositiveIntegerId(body.quantity, "body.quantity");

        const cart = await deps.carts.addItem(auth.userId, {
          productId: body.product_id,
          quantity: body.quantity,
          color: body.color,
        });

        return { data: toPublicCart(cart) };
      },
      {
        body: t.Object(
          {
            product_id: t.Integer({ minimum: 1 }),
            quantity: t.Integer({ minimum: 1 }),
            color: t.Optional(t.Nullable(t.String({ maxLength: 50 }))),
          },
          { additionalProperties: false },
        ),
        response: {
          200: t.Object({
            data: CartSchema,
          }),
        },
        detail: {
          tags: ["Cart"],
          summary: "Add an item to the current user's cart",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .patch(
      "/items/:id",
      async ({ auth, params, body }) => {
        assertPositiveIntegerId(params.id, "params.id");
        assertPositiveIntegerId(body.quantity, "body.quantity");

        const cart = await deps.carts.updateItemQuantity(
          auth.userId,
          params.id,
          body.quantity,
        );

        return { data: toPublicCart(cart) };
      },
      {
        params: PositiveIntIdParam,
        body: t.Object(
          {
            quantity: t.Integer({ minimum: 1 }),
          },
          { additionalProperties: false },
        ),
        response: {
          200: t.Object({
            data: CartSchema,
          }),
        },
        detail: {
          tags: ["Cart"],
          summary: "Update quantity for a cart item",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .delete(
      "/items/:id",
      async ({ auth, params }) => {
        assertPositiveIntegerId(params.id, "params.id");

        const cart = await deps.carts.removeItem(auth.userId, params.id);
        return { data: toPublicCart(cart) };
      },
      {
        params: PositiveIntIdParam,
        response: {
          200: t.Object({
            data: CartSchema,
          }),
        },
        detail: {
          tags: ["Cart"],
          summary: "Remove an item from the current user's cart",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .delete(
      "/",
      async ({ auth }) => {
        const cart = await deps.carts.clearCart(auth.userId);
        return { data: toPublicCart(cart) };
      },
      {
        response: {
          200: t.Object({
            data: CartSchema,
          }),
        },
        detail: {
          tags: ["Cart"],
          summary: "Clear all items from the current user's cart",
          security: [{ bearerAuth: [] }],
        },
      },
    );
}
