import { Elysia } from "elysia";
import { createHealthPlugin } from "./health/plugin";
import type { ReadinessProbes } from "./health/readiness";
import {
  createErrorHandlerPlugin,
  type ErrorHandlerPluginOptions,
} from "./plugins/error-handler";
import { createSecurityPlugin } from "./plugins/security";
import { createApiV1Plugin } from "./routes/v1";

export interface CreateAppOptions {
  allowedOrigins?: string[];
  trustProxy?: boolean;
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

  return new Elysia({ name: "niche-ecommerce-api" })
    .use(createSecurityPlugin({ allowedOrigins }))
    .use(
      createErrorHandlerPlugin({
        onUnexpectedError: options.onUnexpectedError,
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
