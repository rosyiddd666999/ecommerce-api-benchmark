import { Elysia } from "elysia";
import { type ReadinessProbes, runReadinessChecks } from "./health/readiness";

const APP_VERSION = "0.1.0";

export interface CreateAppOptions {
  readinessProbes?: ReadinessProbes;
  readinessTimeoutMs?: number;
}

/**
 * Create the Elysia application instance without binding a network port.
 */
export function createApp(options: CreateAppOptions = {}) {
  return new Elysia({ name: "niche-ecommerce-api" })
    .get("/health", () => ({
      status: "ok",
      uptime_seconds: Math.floor(process.uptime()),
      version: APP_VERSION,
    }))
    .get("/ready", async ({ set }) => {
      if (!options.readinessProbes) {
        set.status = 503;
        return {
          status: "error",
          code: "SERVICE_UNAVAILABLE",
          checks: {
            mysql: "error",
            redis: "error",
            minio: "error",
          },
        };
      }

      const result = await runReadinessChecks(
        options.readinessProbes,
        options.readinessTimeoutMs,
      );

      if (!result.healthy) {
        set.status = 503;
        return {
          status: "error",
          code: "SERVICE_UNAVAILABLE",
          checks: result.checks,
        };
      }

      return {
        status: "ok",
        checks: result.checks,
      };
    });
}

export type App = ReturnType<typeof createApp>;
