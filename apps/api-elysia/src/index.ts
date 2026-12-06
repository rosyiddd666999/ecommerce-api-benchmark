import { createApp } from "./app";
import { ConfigValidationError, loadConfig } from "./config/env";
import { createReadinessResources } from "./health/readiness";
import { createLogger } from "./logging/logger";
import {
  createRateLimitConfigFromAppConfig,
  RedisRateLimitStore,
} from "./rate-limit/limiter";
import { createRedisClient } from "./redis/client";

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
const rateLimitRedis = createRedisClient({
  url: config.redis.url,
  password: config.redis.password,
});

const app = createApp({
  allowedOrigins: config.allowedOrigins,
  trustProxy: config.trustProxy,
  logger,
  rateLimit: {
    config: createRateLimitConfigFromAppConfig(config),
    store: new RedisRateLimitStore(rateLimitRedis),
  },
  readinessProbes: probes,
}).listen(config.port);

const shutdown = async () => {
  logger.info("Shutting down API server");
  await app.stop();
  await Promise.allSettled([close(), rateLimitRedis.quit()]);
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

logger.info(
  {
    env: config.nodeEnv,
    port: app.server?.port ?? config.port,
  },
  "API server listening",
);
