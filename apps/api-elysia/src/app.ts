import { Elysia } from "elysia";
import type { RefreshCookieConfig } from "./auth/cookies";
import { extractBearerToken } from "./auth/guards";
import type { JwtService } from "./auth/jwt";
import type { AuthTokenService } from "./auth/token-service";
import type { ProductCache } from "./cache/product-cache";
import type { CategoryRepository } from "./catalog/category-repository";
import type { ProductRepository } from "./catalog/product-repository";
import type { CartRepository } from "./commerce/cart-repository";
import type { CouponRepository } from "./commerce/coupon-repository";
import type { OrderRepository } from "./commerce/order-repository";
import {
  MockPaymentProvider,
  type PaymentGateway,
} from "./commerce/payment-gateway";
import type { ReviewRepository } from "./commerce/review-repository";
import {
  CryptoStripeWebhookVerifier,
  noopWebhookEventProcessor,
  type StripeWebhookVerifier,
  type WebhookEventProcessor,
} from "./commerce/stripe-webhook";
import { ServiceUnavailableError } from "./errors/app-error";
import { createHealthPlugin } from "./health/plugin";
import type { ReadinessProbes } from "./health/readiness";
import type { AppLogger } from "./logging/logger";
import { createLogger, sanitizeErrorForLog } from "./logging/logger";
import type { MediaStorage } from "./media/storage";
import {
  createMetricsRegistry,
  type MetricsRegistry,
} from "./metrics/registry";
import {
  createErrorHandlerPlugin,
  type ErrorHandlerPluginOptions,
} from "./plugins/error-handler";
import {
  createMetricsPlugin,
  finalizeHttpRequestMetrics,
} from "./plugins/metrics";
import { createOpenApiPlugin } from "./plugins/openapi";
import {
  createRateLimitPlugin,
  type RateLimitPluginOptions,
} from "./plugins/rate-limit";
import { createRequestLoggerPlugin } from "./plugins/request-logger";
import { createSecurityPlugin } from "./plugins/security";
import {
  MemoryRateLimitStore,
  type RateLimitConfig,
  type RateLimitStore,
} from "./rate-limit/limiter";
import { createApiV1Plugin } from "./routes/v1";
import type { UserRepository } from "./users/repository";

export interface CreateAppRateLimitOptions {
  config: RateLimitConfig;
  store: RateLimitStore;
  resolveUserId?: RateLimitPluginOptions["resolveUserId"];
}

export interface CreateAppAuthOptions {
  users: UserRepository;
  jwt: JwtService;
  tokenService: AuthTokenService;
  cookie: RefreshCookieConfig;
}

export interface CreateAppCatalogOptions {
  categories: CategoryRepository;
  products: ProductRepository;
  productCache?: ProductCache;
  mediaStorage?: MediaStorage;
  publicAssetBaseUrl: string;
}

export interface CreateAppCommerceOptions {
  carts: CartRepository;
  coupons?: CouponRepository;
  orders?: OrderRepository;
  reviews?: ReviewRepository;
  paymentGateway?: PaymentGateway;
  stripeWebhookSecret?: string;
  webhookVerifier?: StripeWebhookVerifier;
  webhookProcessor?: WebhookEventProcessor;
  shippingFlatIdr?: number;
}

export interface CreateAppOptions {
  allowedOrigins?: string[];
  trustProxy?: boolean;
  logger?: AppLogger;
  jwt?: JwtService;
  auth?: CreateAppAuthOptions;
  catalog?: CreateAppCatalogOptions;
  commerce?: CreateAppCommerceOptions;
  rateLimit?: CreateAppRateLimitOptions;
  readinessProbes?: ReadinessProbes;
  readinessTimeoutMs?: number;
  metrics?: MetricsRegistry;
  metricsEnabled?: boolean;
  onUnexpectedError?: ErrorHandlerPluginOptions["onUnexpectedError"];
}

const DEFAULT_ALLOWED_ORIGINS = ["http://localhost:3001"];

function createUnconfiguredCouponRepository(): CouponRepository {
  const unconfigured = (): never => {
    throw new ServiceUnavailableError("Commerce service is not configured");
  };

  return {
    list: async () => unconfigured(),
    findById: async () => unconfigured(),
    findByCode: async () => unconfigured(),
    create: async () => unconfigured(),
    update: async () => unconfigured(),
    deactivate: async () => unconfigured(),
    countRedemptions: async () => unconfigured(),
  };
}

function createUnconfiguredOrderRepository(): OrderRepository {
  const unconfigured = (): never => {
    throw new ServiceUnavailableError("Commerce service is not configured");
  };

  return {
    checkout: async () => unconfigured(),
    attachPaymentSession: async () => unconfigured(),
    compensateFailedPaymentInit: async () => unconfigured(),
    cancelOrder: async () => unconfigured(),
    advanceStatus: async () => unconfigured(),
    listByUser: async () => unconfigured(),
    findByIdForViewer: async () => unconfigured(),
  };
}

function createUnconfiguredReviewRepository(): ReviewRepository {
  const unconfigured = (): never => {
    throw new ServiceUnavailableError("Commerce service is not configured");
  };

  return {
    listByProduct: async () => unconfigured(),
    create: async () => unconfigured(),
    update: async () => unconfigured(),
    delete: async () => unconfigured(),
  };
}

function createUnconfiguredCommerceOptions(): CreateAppCommerceOptions {
  const unconfigured = (): never => {
    throw new ServiceUnavailableError("Commerce service is not configured");
  };

  return {
    carts: {
      getCart: async () => unconfigured(),
      addItem: async () => unconfigured(),
      updateItemQuantity: async () => unconfigured(),
      removeItem: async () => unconfigured(),
      clearCart: async () => unconfigured(),
    },
    coupons: createUnconfiguredCouponRepository(),
    orders: createUnconfiguredOrderRepository(),
    reviews: createUnconfiguredReviewRepository(),
    shippingFlatIdr: 15_000,
  };
}

function createUnconfiguredCatalogOptions(): CreateAppCatalogOptions {
  const unconfigured = (): never => {
    throw new ServiceUnavailableError("Catalog service is not configured");
  };

  return {
    categories: {
      list: async () => unconfigured(),
      findById: async () => unconfigured(),
      create: async () => unconfigured(),
      update: async () => unconfigured(),
      delete: async () => unconfigured(),
    },
    products: {
      list: async () => unconfigured(),
      findById: async () => unconfigured(),
      create: async () => unconfigured(),
      update: async () => unconfigured(),
      softDelete: async () => unconfigured(),
      attachImage: async () => unconfigured(),
      detachImage: async () => unconfigured(),
    },
    publicAssetBaseUrl: "http://localhost:9000/ecommerce",
  };
}

function createUnconfiguredAuthOptions(): CreateAppAuthOptions {
  const unconfigured = (): never => {
    throw new ServiceUnavailableError(
      "Authentication service is not configured",
    );
  };

  return {
    users: {
      createCustomer: async () => unconfigured(),
      findByEmail: async () => unconfigured(),
      findById: async () => unconfigured(),
      updateProfile: async () => unconfigured(),
    },
    jwt: {
      accessTtlSeconds: 900,
      signAccessToken: async () => unconfigured(),
      verifyAccessToken: async () => unconfigured(),
    },
    tokenService: {
      refreshTtlSeconds: 7 * 24 * 60 * 60,
      issueSessionTokens: async () => unconfigured(),
      refreshSession: async () => unconfigured(),
      revokeSession: async () => unconfigured(),
      revokeAllUserSessions: async () => unconfigured(),
    },
    cookie: {
      secure: false,
      maxAgeSeconds: 7 * 24 * 60 * 60,
    },
  };
}

/**
 * Create the Elysia application composition root without binding a network port.
 */
export function createApp(options: CreateAppOptions = {}) {
  const allowedOrigins = options.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
  const logger = options.logger ?? createLogger({ enabled: false });
  const authDeps = options.auth ?? createUnconfiguredAuthOptions();
  const catalogDeps = options.catalog ?? createUnconfiguredCatalogOptions();
  const commerceDeps = options.commerce ?? createUnconfiguredCommerceOptions();
  const jwtForRateLimit = options.jwt ?? options.auth?.jwt;

  const handleUnexpectedError: ErrorHandlerPluginOptions["onUnexpectedError"] =
    (error, requestId) => {
      logger.error(
        { request_id: requestId, err: sanitizeErrorForLog(error) },
        "Unhandled request error",
      );
      options.onUnexpectedError?.(error, requestId);
    };

  const rateLimit = options.rateLimit ?? {
    config: {
      enabled: false,
      windowSeconds: 60,
      limits: { auth: 10, orders: 30, products: 120, api: 300 },
    },
    store: new MemoryRateLimitStore(),
  };

  const resolveUserId =
    rateLimit.resolveUserId ??
    (jwtForRateLimit
      ? async (ctx: unknown) => {
          const request = (ctx as { request?: Request }).request;
          if (!request) {
            return undefined;
          }
          const token = extractBearerToken(request);
          if (!token) {
            return undefined;
          }
          try {
            const claims = await jwtForRateLimit.verifyAccessToken(token);
            return claims.userId;
          } catch {
            return undefined;
          }
        }
      : undefined);

  const metricsRegistry =
    options.metrics ?? createMetricsRegistry({ collectDefaultMetrics: false });

  return new Elysia({ name: "niche-ecommerce-api" })
    .use(
      createRequestLoggerPlugin({
        logger,
        trustProxy: options.trustProxy,
      }),
    )
    .use(createSecurityPlugin({ allowedOrigins }))
    .use(
      createErrorHandlerPlugin({
        onUnexpectedError: handleUnexpectedError,
        onErrorResponse: (request, route, status) => {
          finalizeHttpRequestMetrics(metricsRegistry, request, route, status);
        },
      }),
    )
    .use(
      createMetricsPlugin({
        metrics: metricsRegistry,
        enabled: options.metricsEnabled ?? false,
      }),
    )
    .use(
      createRateLimitPlugin({
        config: rateLimit.config,
        store: rateLimit.store,
        trustProxy: options.trustProxy,
        resolveUserId,
      }),
    )
    .use(
      createHealthPlugin({
        readinessProbes: options.readinessProbes,
        readinessTimeoutMs: options.readinessTimeoutMs,
      }),
    )
    .use(
      createApiV1Plugin({
        ...authDeps,
        ...catalogDeps,
        carts: commerceDeps.carts,
        coupons: commerceDeps.coupons ?? createUnconfiguredCouponRepository(),
        orders: commerceDeps.orders ?? createUnconfiguredOrderRepository(),
        reviews: commerceDeps.reviews ?? createUnconfiguredReviewRepository(),
        paymentGateway:
          commerceDeps.paymentGateway ?? new MockPaymentProvider(),
        webhookVerifier:
          commerceDeps.webhookVerifier ??
          new CryptoStripeWebhookVerifier(
            commerceDeps.stripeWebhookSecret ?? "",
          ),
        webhookProcessor:
          commerceDeps.webhookProcessor ?? noopWebhookEventProcessor,
        shippingFlatIdr: commerceDeps.shippingFlatIdr ?? 15_000,
        logger,
        trustProxy: options.trustProxy ?? false,
      }),
    )
    .use(createOpenApiPlugin());
}

export type App = ReturnType<typeof createApp>;
