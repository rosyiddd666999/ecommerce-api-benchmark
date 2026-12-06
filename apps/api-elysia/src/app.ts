import { Elysia } from "elysia";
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
import { createRequestLoggerPlugin } from "./plugins/request-logger";
import { createSecurityPlugin } from "./plugins/security";
import { createApiV1Plugin } from "./routes/v1";

export interface CreateAppOptions {
  allowedOrigins?: string[];
  trustProxy?: boolean;
  logger?: AppLogger;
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
      createHealthPlugin({
        readinessProbes: options.readinessProbes,
        readinessTimeoutMs: options.readinessTimeoutMs,
      }),
    )
    .use(createApiV1Plugin());
}

export type App = ReturnType<typeof createApp>;
