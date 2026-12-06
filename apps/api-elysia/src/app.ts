import { Elysia } from "elysia";
import { extractBearerToken } from "./auth/guards";
import type { JwtService } from "./auth/jwt";
import { createHealthPlugin } from "./health/plugin";
import type { ReadinessProbes } from "./health/readiness";
import {
  type AppLogger,
  createLogger,
  sanitizeErrorForLog,
} from "./logging/logger";
import {
  createErrorHandlerPlugin,
  type ErrorHandlerPluginOptions,
} from "./plugins/error-handler";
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

export interface CreateAppRateLimitOptions {
  config: RateLimitConfig;
  store: RateLimitStore;
  resolveUserId?: RateLimitPluginOptions["resolveUserId"];
}

export interface CreateAppOptions {
  allowedOrigins?: string[];
  trustProxy?: boolean;
  logger?: AppLogger;
  jwt?: JwtService;
  rateLimit?: CreateAppRateLimitOptions;
  readinessProbes?: ReadinessProbes;
  readinessTimeoutMs?: number;
  onUnexpectedError?: ErrorHandlerPluginOptions["onUnexpectedError"];
}

const DEFAULT_ALLOWED_ORIGINS = ["http://localhost:3001"];

/**
 * Create the Elysia application composition root without binding a network port.
 */
export function createApp(options: CreateAppOptions = {}) {
  const allowedOrigins = options.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
  const logger = options.logger ?? createLogger({ enabled: false });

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
    (options.jwt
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
            const claims = await options.jwt?.verifyAccessToken(token);
            return claims?.userId;
          } catch {
            return undefined;
          }
        }
      : undefined);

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
    .use(createApiV1Plugin());
}

export type App = ReturnType<typeof createApp>;
