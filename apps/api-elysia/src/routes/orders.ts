import { Elysia, t } from "elysia";
import { createAuthGuards } from "../auth/guards";
import type { JwtService } from "../auth/jwt";
import type { ProductCache } from "../cache/product-cache";
import {
  computeCheckoutPayloadHash,
  extractIdempotencyKey,
} from "../commerce/idempotency";
import {
  type OrderRepository,
  type PaymentCheckoutMetadata,
  toPublicOrder,
} from "../commerce/order-repository";
import type { PaymentGateway } from "../commerce/payment-gateway";
import {
  NotFoundAppError,
  ServiceUnavailableError,
  ValidationAppError,
} from "../errors/app-error";
import type { UserRepository } from "../users/repository";
import { PaginationMetaSchema } from "./products";

export interface OrdersRoutesDeps {
  orders: OrderRepository;
  paymentGateway: PaymentGateway;
  productCache?: ProductCache;
  users: UserRepository;
  jwt: JwtService;
  shippingFlatIdr: number;
}

export const OrderShippingAddressSchema = t.Object(
  {
    recipient: t.String({ minLength: 2, maxLength: 150 }),
    phone: t.String({ minLength: 8, maxLength: 32 }),
    street: t.String({ minLength: 3, maxLength: 255 }),
    city: t.String({ minLength: 2, maxLength: 100 }),
    postal_code: t.String({ minLength: 3, maxLength: 20 }),
    country: t.String({ minLength: 2, maxLength: 2 }),
  },
  { additionalProperties: false },
);

export const OrderStatusSchema = t.Union([
  t.Literal("pending"),
  t.Literal("paid"),
  t.Literal("processing"),
  t.Literal("shipped"),
  t.Literal("delivered"),
  t.Literal("cancelled"),
  t.Literal("expired"),
  t.Literal("refunded"),
]);

export const PaymentStatusSchema = t.Union([
  t.Literal("pending"),
  t.Literal("paid"),
  t.Literal("failed"),
  t.Literal("expired"),
  t.Literal("refunded"),
]);

export const OrderItemSchema = t.Object({
  id: t.Number(),
  product_id: t.Nullable(t.Number()),
  product_title: t.String(),
  quantity: t.Number(),
  color: t.Nullable(t.String()),
  unit_price: t.Number(),
  line_total: t.Number(),
});

export const OrderSchema = t.Object({
  id: t.Number(),
  user_id: t.Number(),
  status: OrderStatusSchema,
  payment_status: PaymentStatusSchema,
  subtotal: t.Number(),
  discount: t.Number(),
  tax: t.Number(),
  shipping_price: t.Number(),
  total: t.Number(),
  shipping_address: OrderShippingAddressSchema,
  items: t.Array(OrderItemSchema),
  created_at: t.String(),
  paid_at: t.Nullable(t.String()),
});

export const CheckoutResponseSchema = t.Object({
  id: t.Number(),
  status: OrderStatusSchema,
  payment_status: PaymentStatusSchema,
  subtotal: t.Number(),
  discount: t.Number(),
  tax: t.Number(),
  shipping_price: t.Number(),
  total: t.Number(),
  payment: t.Object({
    provider: t.Union([t.Literal("mock"), t.Literal("stripe")]),
    checkout_url: t.String(),
    session_id: t.String(),
  }),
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

export function createOrdersRoutesPlugin(deps: OrdersRoutesDeps) {
  const guards = createAuthGuards({
    jwt: deps.jwt,
    userLookup: deps.users,
  });

  const customerRoutes = new Elysia({
    name: "orders-customer-routes",
    prefix: "/orders",
  })
    .use(guards.requireAuth())
    .post(
      "/",
      async ({ auth, body, request, set }) => {
        const idempotencyKey = extractIdempotencyKey(request);
        const mappedItems = body.items?.map((item) => ({
          productId: item.product_id,
          quantity: item.quantity,
          color: item.color,
        }));
        const idempotencyPayloadHash = computeCheckoutPayloadHash({
          items: mappedItems,
          shippingAddress: body.shipping_address,
          couponCode: body.coupon_code,
        });

        const result = await deps.orders.checkout({
          userId: auth.userId,
          items: mappedItems,
          shippingAddress: body.shipping_address,
          couponCode: body.coupon_code,
          shippingFlatIdr: deps.shippingFlatIdr,
          idempotencyKey,
          idempotencyPayloadHash,
        });

        const { order } = result;
        if (result.replayed) {
          set.status = 201;
          return {
            data: {
              id: order.id,
              status: order.status,
              payment_status: order.paymentStatus,
              subtotal: order.subtotal,
              discount: order.discount,
              tax: order.tax,
              shipping_price: order.shippingPrice,
              total: order.total,
              payment: deps.paymentGateway.buildCheckoutMetadata(
                order.id,
                order.stripeSessionId,
              ),
            },
          };
        }

        await Promise.all(
          result.touchedProductIds.map((productId) =>
            deps.productCache?.invalidateProduct(productId),
          ),
        );

        let paymentSession: PaymentCheckoutMetadata;
        try {
          const customer = await deps.users.findById(auth.userId);
          paymentSession = await deps.paymentGateway.createCheckoutSession({
            orderId: order.id,
            userId: auth.userId,
            amountIdr: order.total,
            customerEmail: customer?.email,
            items: order.items.map((item) => ({
              title: item.productTitle,
              quantity: item.quantity,
              unitAmountIdr: item.unitPrice,
            })),
            discountIdr: order.discount,
            taxIdr: order.tax,
            shippingIdr: order.shippingPrice,
          });
          await deps.orders.attachPaymentSession(
            order.id,
            paymentSession.session_id,
          );
        } catch (error) {
          const restoredIds = await deps.orders.compensateFailedPaymentInit(
            order.id,
          );
          await Promise.all(
            restoredIds.map((productId) =>
              deps.productCache?.invalidateProduct(productId),
            ),
          );
          throw new ServiceUnavailableError(
            "Unable to initialize payment session; order was cancelled",
            { cause: error },
          );
        }

        set.status = 201;
        return {
          data: {
            id: order.id,
            status: order.status,
            payment_status: order.paymentStatus,
            subtotal: order.subtotal,
            discount: order.discount,
            tax: order.tax,
            shipping_price: order.shippingPrice,
            total: order.total,
            payment: paymentSession,
          },
        };
      },
      {
        body: t.Object(
          {
            items: t.Optional(
              t.Array(
                t.Object(
                  {
                    product_id: t.Integer({ minimum: 1 }),
                    quantity: t.Integer({ minimum: 1, maximum: 100 }),
                    color: t.Optional(t.Nullable(t.String({ maxLength: 50 }))),
                  },
                  { additionalProperties: false },
                ),
                { minItems: 1, maxItems: 50 },
              ),
            ),
            shipping_address: t.Optional(OrderShippingAddressSchema),
            coupon_code: t.Optional(t.Nullable(t.String({ maxLength: 50 }))),
          },
          { additionalProperties: false },
        ),
        response: {
          201: t.Object({
            data: CheckoutResponseSchema,
          }),
        },
        detail: {
          tags: ["Orders"],
          summary: "Create an order via cart or direct items checkout",
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: "Idempotency-Key",
              in: "header",
              required: true,
              schema: { type: "string", minLength: 1, maxLength: 100 },
              description: "Unique client key preventing duplicate orders",
            },
          ],
        },
      },
    )
    .get(
      "/",
      async ({ auth, query }) => {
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

        const result = await deps.orders.listByUser(auth.userId, {
          page,
          limit,
        });

        return {
          data: result.items.map(toPublicOrder),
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
            data: t.Array(OrderSchema),
            meta: PaginationMetaSchema,
          }),
        },
        detail: {
          tags: ["Orders"],
          summary: "List authenticated user's own orders",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .get(
      "/:id",
      async ({ auth, params }) => {
        assertPositiveInt(params.id, "params.id");
        const order = await deps.orders.findByIdForViewer(params.id, {
          userId: auth.userId,
          role: auth.role,
        });
        if (!order) {
          throw new NotFoundAppError("Order not found");
        }

        return { data: toPublicOrder(order) };
      },
      {
        params: PositiveIntIdParam,
        response: {
          200: t.Object({
            data: OrderSchema,
          }),
        },
        detail: {
          tags: ["Orders"],
          summary: "Get an order by ID (owner or admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .post(
      "/:id/cancel",
      async ({ auth, params }) => {
        assertPositiveInt(params.id, "params.id");
        const result = await deps.orders.cancelOrder(params.id, {
          userId: auth.userId,
          role: auth.role,
        });

        await Promise.all(
          result.touchedProductIds.map((productId) =>
            deps.productCache?.invalidateProduct(productId),
          ),
        );

        return { data: toPublicOrder(result.order) };
      },
      {
        params: PositiveIntIdParam,
        response: {
          200: t.Object({
            data: OrderSchema,
          }),
        },
        detail: {
          tags: ["Orders"],
          summary: "Cancel a pending order and restore product stock",
          security: [{ bearerAuth: [] }],
        },
      },
    );

  const adminRoutes = new Elysia({
    name: "orders-admin-routes",
    prefix: "/orders",
  })
    .use(guards.requireRole("admin"))
    .patch(
      "/:id/status",
      async ({ params, body }) => {
        assertPositiveInt(params.id, "params.id");
        const updated = await deps.orders.advanceStatus(params.id, body.status);
        return { data: toPublicOrder(updated) };
      },
      {
        params: PositiveIntIdParam,
        body: t.Object(
          {
            status: OrderStatusSchema,
          },
          { additionalProperties: false },
        ),
        response: {
          200: t.Object({
            data: OrderSchema,
          }),
        },
        detail: {
          tags: ["Orders"],
          summary:
            "Advance paid order status (paid -> processing -> shipped -> delivered) (admin)",
          security: [{ bearerAuth: [] }],
        },
      },
    );

  return new Elysia({ name: "orders-routes" })
    .use(customerRoutes)
    .use(adminRoutes);
}
