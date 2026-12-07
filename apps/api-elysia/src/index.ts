import { createApp } from "./app";
import { createQueues, quitRedisQuietly } from "./async/queues";
import { createJwtService } from "./auth/jwt";
import {
  createAuthTokenService,
  MySqlRefreshTokenStore,
} from "./auth/token-service";
import { createProductCache, RedisCacheStore } from "./cache/product-cache";
import { MySqlCategoryRepository } from "./catalog/category-repository";
import { MySqlProductRepository } from "./catalog/product-repository";
import { MySqlCartRepository } from "./commerce/cart-repository";
import { MySqlCouponRepository } from "./commerce/coupon-repository";
import { MySqlOrderRepository } from "./commerce/order-repository";
import { createPaymentGateway } from "./commerce/payment-gateway";
import { MySqlReviewRepository } from "./commerce/review-repository";
import { MySqlWebhookEventProcessor } from "./commerce/webhook-processor";
import { ConfigValidationError, loadConfig } from "./config/env";
import { createDb } from "./db";
import {
  createReadinessResources,
  runReadinessChecks,
} from "./health/readiness";
import {
  createGracefulShutdownCoordinator,
  registerProcessShutdownSignals,
} from "./lifecycle/shutdown";
import { createLogger } from "./logging/logger";
import { BunS3MediaStorage } from "./media/storage";
import { createMetricsRegistry, readMySqlPoolStats } from "./metrics/registry";
import {
  createRateLimitConfigFromAppConfig,
  RedisRateLimitStore,
} from "./rate-limit/limiter";
import { createRedisClient } from "./redis/client";
import { MySqlUserRepository } from "./users/repository";

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (error) {
  if (error instanceof ConfigValidationError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}

const logger = createLogger({ level: config.logLevel });
const { probes, close } = createReadinessResources(config);
const { db, pool } = createDb(config.database.url, config.database.poolSize);
const redis = createRedisClient({
  url: config.redis.url,
  password: config.redis.password,
});

const jwt = createJwtService({
  accessSecret: config.auth.jwtAccessSecret,
  accessTtl: config.auth.jwtAccessTtl,
});
const tokenService = createAuthTokenService({
  jwt,
  store: new MySqlRefreshTokenStore(db),
  refreshTtl: config.auth.jwtRefreshTtl,
});
const users = new MySqlUserRepository(db);
const categories = new MySqlCategoryRepository(db);
const products = new MySqlProductRepository(db);
const carts = new MySqlCartRepository(db);
const coupons = new MySqlCouponRepository(db);
const orders = new MySqlOrderRepository(db);
const reviews = new MySqlReviewRepository(db);
const paymentGateway = createPaymentGateway(config.payments, config.appUrl);
const webhookProcessor = new MySqlWebhookEventProcessor(db);
const queues = createQueues({
  redisUrl: config.redis.url,
  redisPassword: config.redis.password,
  prefix: config.queue.prefix,
});
const metrics = createMetricsRegistry({
  collectors: {
    inspectDbPool: () => readMySqlPoolStats(pool),
    inspectDependencies: async () => {
      const readiness = await runReadinessChecks(probes, 1_500);
      return {
        mysql: readiness.checks.mysql === "ok",
        redis: readiness.checks.redis === "ok",
      };
    },
    inspectQueues: () => queues.getQueueDepths(),
  },
});
const productCache = createProductCache({
  store: new RedisCacheStore(redis, logger),
  onCacheEvent: (event, scope) => metrics.recordCacheEvent(event, scope),
});

const app = createApp({
  allowedOrigins: config.allowedOrigins,
  trustProxy: config.trustProxy,
  logger,
  auth: {
    users,
    jwt,
    tokenService,
    cookie: {
      secure: config.auth.cookieSecure,
      domain: config.auth.cookieDomain || undefined,
      maxAgeSeconds: tokenService.refreshTtlSeconds,
    },
  },
  catalog: {
    categories,
    products,
    productCache,
    mediaStorage: new BunS3MediaStorage(config.s3),
    publicAssetBaseUrl: config.s3.publicUrl,
  },
  commerce: {
    carts,
    coupons,
    orders,
    reviews,
    paymentGateway,
    stripeWebhookSecret: config.payments.stripeWebhookSecret,
    webhookProcessor,
    shippingFlatIdr: config.payments.shippingFlatIdr,
  },
  rateLimit: {
    config: createRateLimitConfigFromAppConfig(config),
    store: new RedisRateLimitStore(redis),
  },
  readinessProbes: probes,
  metrics,
  metricsEnabled: config.observability.metricsEnabled,
}).listen(config.port);

const shutdownCoordinator = createGracefulShutdownCoordinator({
  logger,
  processName: "api-server",
  steps: [
    {
      name: "http-server",
      run: () => app.stop(),
    },
    {
      name: "queues",
      run: () => queues.close(),
    },
    {
      name: "readiness-probes",
      run: () => close(),
    },
    {
      name: "redis-client",
      run: () => quitRedisQuietly(redis),
    },
    {
      name: "mysql-pool",
      run: () => pool.end(),
    },
  ],
  onComplete: (result) => {
    process.exit(result.timedOut ? 1 : 0);
  },
});

registerProcessShutdownSignals(shutdownCoordinator);

logger.info(
  {
    env: config.nodeEnv,
    port: app.server?.port ?? config.port,
  },
  "API server listening",
);
