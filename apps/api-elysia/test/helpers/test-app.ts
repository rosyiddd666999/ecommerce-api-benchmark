import { createApp } from "../../src/app";
import { createJwtService } from "../../src/auth/jwt";
import {
  createAuthTokenService,
  MemoryRefreshTokenStore,
} from "../../src/auth/token-service";
import {
  createProductCache,
  MemoryCacheStore,
} from "../../src/cache/product-cache";
import { MemoryCategoryRepository } from "../../src/catalog/category-repository";
import { MemoryProductRepository } from "../../src/catalog/product-repository";
import { MemoryCartRepository } from "../../src/commerce/cart-repository";
import { MemoryCouponRepository } from "../../src/commerce/coupon-repository";
import { MemoryOrderRepository } from "../../src/commerce/order-repository";
import { MemoryOutboxStore } from "../../src/commerce/outbox";
import {
  MockPaymentProvider,
  type PaymentGateway,
} from "../../src/commerce/payment-gateway";
import { MemoryReviewRepository } from "../../src/commerce/review-repository";
import type { WebhookEventProcessor } from "../../src/commerce/stripe-webhook";
import { MemoryWebhookEventProcessor } from "../../src/commerce/webhook-processor";
import type { CreateLoggerOptions } from "../../src/logging/logger";
import { createLogger } from "../../src/logging/logger";
import { MemoryMediaStorage } from "../../src/media/storage";
import type { RateLimitConfig } from "../../src/rate-limit/limiter";
import { MemoryRateLimitStore } from "../../src/rate-limit/limiter";
import { MemoryUserRepository } from "../../src/users/repository";

export interface CreateTestAppBundleOptions {
  now?: () => number;
  rateLimitConfig?: RateLimitConfig;
  loggerOptions?: CreateLoggerOptions;
  trustProxy?: boolean;
  shippingFlatIdr?: number;
  paymentGateway?: PaymentGateway;
  stripeWebhookSecret?: string;
  webhookProcessor?: WebhookEventProcessor;
}

/**
 * Create an isolated in-memory App composition with synchronized user and refresh-token stores.
 */
export function createTestAppBundle(options: CreateTestAppBundleOptions = {}) {
  const baseUsers = new MemoryUserRepository();
  const tokenStore = new MemoryRefreshTokenStore();
  let products: MemoryProductRepository;
  const categories = new MemoryCategoryRepository((categoryId) =>
    products.hasProductsInCategory(categoryId),
  );
  products = new MemoryProductRepository(categories);
  const carts = new MemoryCartRepository(products);
  const coupons = new MemoryCouponRepository();
  const cacheStore = new MemoryCacheStore(options.now);
  const productCache = createProductCache({ store: cacheStore });
  const mediaStorage = new MemoryMediaStorage(
    "http://localhost:9000/ecommerce",
  );
  const rateLimitStore = new MemoryRateLimitStore(options.now);

  const users: MemoryUserRepository = Object.assign(baseUsers, {
    async createCustomer(
      input: Parameters<MemoryUserRepository["createCustomer"]>[0],
    ) {
      const created = await MemoryUserRepository.prototype.createCustomer.call(
        baseUsers,
        input,
      );
      tokenStore.setUser({
        id: created.id,
        role: created.role,
        active: created.active,
      });
      return created;
    },
  });

  const outboxStore = new MemoryOutboxStore();
  const orders = new MemoryOrderRepository({
    users,
    products,
    carts,
    coupons,
    outbox: outboxStore,
  });
  const reviews = new MemoryReviewRepository({
    users,
    products,
    orders,
  });
  const paymentGateway = options.paymentGateway ?? new MockPaymentProvider();
  const webhookProcessor =
    options.webhookProcessor ??
    new MemoryWebhookEventProcessor(orders, outboxStore);

  const jwt = createJwtService({
    accessSecret: "unit-test-access-secret-value-32-chars",
    accessTtl: "15m",
    now: options.now,
  });

  const tokenService = createAuthTokenService({
    jwt,
    store: tokenStore,
    refreshTtl: "7d",
    now: options.now,
  });

  const logger = options.loggerOptions
    ? createLogger(options.loggerOptions)
    : undefined;

  const app = createApp({
    trustProxy: options.trustProxy,
    logger,
    auth: {
      users,
      jwt,
      tokenService,
      cookie: {
        secure: false,
        maxAgeSeconds: tokenService.refreshTtlSeconds,
      },
    },
    catalog: {
      categories,
      products,
      productCache,
      mediaStorage,
      publicAssetBaseUrl: "http://localhost:9000/ecommerce",
    },
    commerce: {
      carts,
      coupons,
      orders,
      reviews,
      paymentGateway,
      stripeWebhookSecret:
        options.stripeWebhookSecret ?? "whsec_unit_test_secret_123456",
      webhookProcessor,
      shippingFlatIdr: options.shippingFlatIdr ?? 15_000,
    },
    rateLimit: options.rateLimitConfig
      ? {
          config: options.rateLimitConfig,
          store: rateLimitStore,
        }
      : undefined,
  });

  return {
    app,
    users,
    categories,
    products,
    carts,
    coupons,
    orders,
    reviews,
    outboxStore,
    paymentGateway,
    productCache,
    cacheStore,
    mediaStorage,
    jwt,
    tokenService,
    tokenStore,
    rateLimitStore,
  };
}
