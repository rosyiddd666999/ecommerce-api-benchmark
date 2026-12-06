import { Elysia, t } from "elysia";
import type { ProductCache } from "../cache/product-cache";
import type { CategoryRepository } from "../catalog/category-repository";
import type { ProductRepository } from "../catalog/product-repository";
import type { CartRepository } from "../commerce/cart-repository";
import type { CouponRepository } from "../commerce/coupon-repository";
import type { OrderRepository } from "../commerce/order-repository";
import type { PaymentGateway } from "../commerce/payment-gateway";
import type { ReviewRepository } from "../commerce/review-repository";
import type {
  StripeWebhookVerifier,
  WebhookEventProcessor,
} from "../commerce/stripe-webhook";
import type { AppLogger } from "../logging/logger";
import type { MediaStorage } from "../media/storage";
import { type AuthRoutesDeps, createAuthRoutesPlugin } from "./auth";
import { createCartRoutesPlugin } from "./cart";
import { createCategoriesRoutesPlugin } from "./categories";
import { createCouponsRoutesPlugin } from "./coupons";
import { createOrdersRoutesPlugin } from "./orders";
import { createProductsRoutesPlugin } from "./products";
import { createReviewsRoutesPlugin } from "./reviews";
import { createUsersRoutesPlugin } from "./users";
import { createWebhooksRoutesPlugin } from "./webhooks";

const API_VERSION = "0.1.0";

export interface ApiV1Deps extends AuthRoutesDeps {
  categories: CategoryRepository;
  products: ProductRepository;
  carts: CartRepository;
  coupons: CouponRepository;
  orders: OrderRepository;
  reviews: ReviewRepository;
  paymentGateway: PaymentGateway;
  webhookVerifier: StripeWebhookVerifier;
  webhookProcessor: WebhookEventProcessor;
  shippingFlatIdr: number;
  logger: AppLogger;
  productCache?: ProductCache;
  mediaStorage?: MediaStorage;
  publicAssetBaseUrl: string;
}

export function createApiV1Plugin(deps: ApiV1Deps) {
  return new Elysia({ name: "api-v1", prefix: "/api/v1" })
    .get(
      "/",
      () => ({
        data: {
          name: "niche-ecommerce-api",
          version: API_VERSION,
          status: "ok",
        },
      }),
      {
        response: {
          200: t.Object({
            data: t.Object({
              name: t.String(),
              version: t.String(),
              status: t.String(),
            }),
          }),
        },
        detail: {
          tags: ["System"],
          summary: "API v1 root metadata",
        },
      },
    )
    .use(createAuthRoutesPlugin(deps))
    .use(createUsersRoutesPlugin({ users: deps.users, jwt: deps.jwt }))
    .use(
      createCategoriesRoutesPlugin({
        categories: deps.categories,
        productCache: deps.productCache,
        users: deps.users,
        jwt: deps.jwt,
        publicAssetBaseUrl: deps.publicAssetBaseUrl,
      }),
    )
    .use(
      createProductsRoutesPlugin({
        products: deps.products,
        productCache: deps.productCache,
        mediaStorage: deps.mediaStorage,
        users: deps.users,
        jwt: deps.jwt,
        publicAssetBaseUrl: deps.publicAssetBaseUrl,
      }),
    )
    .use(
      createCartRoutesPlugin({
        carts: deps.carts,
        users: deps.users,
        jwt: deps.jwt,
      }),
    )
    .use(
      createCouponsRoutesPlugin({
        coupons: deps.coupons,
        carts: deps.carts,
        users: deps.users,
        jwt: deps.jwt,
      }),
    )
    .use(
      createOrdersRoutesPlugin({
        orders: deps.orders,
        paymentGateway: deps.paymentGateway,
        productCache: deps.productCache,
        users: deps.users,
        jwt: deps.jwt,
        shippingFlatIdr: deps.shippingFlatIdr,
      }),
    )
    .use(
      createWebhooksRoutesPlugin({
        webhookVerifier: deps.webhookVerifier,
        webhookProcessor: deps.webhookProcessor,
        productCache: deps.productCache,
        logger: deps.logger,
      }),
    )
    .use(
      createReviewsRoutesPlugin({
        reviews: deps.reviews,
        productCache: deps.productCache,
        users: deps.users,
        jwt: deps.jwt,
      }),
    );
}
