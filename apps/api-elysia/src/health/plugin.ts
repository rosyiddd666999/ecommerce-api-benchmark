import { Elysia, t } from "elysia";
import { type ReadinessProbes, runReadinessChecks } from "./readiness";

const APP_VERSION = "0.1.0";

const DependencyStatusSchema = t.Union([t.Literal("ok"), t.Literal("error")]);

const ReadinessChecksSchema = t.Object({
  mysql: DependencyStatusSchema,
  redis: DependencyStatusSchema,
  minio: DependencyStatusSchema,
});

export interface HealthPluginOptions {
  readinessProbes?: ReadinessProbes;
  readinessTimeoutMs?: number;
}

export function createHealthPlugin(options: HealthPluginOptions = {}) {
  return new Elysia({ name: "health-plugin" })
    .get(
      "/health",
      () => ({
        status: "ok" as const,
        uptime_seconds: Math.floor(process.uptime()),
        version: APP_VERSION,
      }),
      {
        response: {
          200: t.Object({
            status: t.Literal("ok"),
            uptime_seconds: t.Number(),
            version: t.String(),
          }),
        },
        detail: {
          tags: ["System"],
          summary: "Service liveness check",
        },
      },
    )
    .get(
      "/ready",
      async ({ set }) => {
        if (!options.readinessProbes) {
          set.status = 503;
          return {
            status: "error" as const,
            code: "SERVICE_UNAVAILABLE" as const,
            checks: {
              mysql: "error" as const,
              redis: "error" as const,
              minio: "error" as const,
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
            status: "error" as const,
            code: "SERVICE_UNAVAILABLE" as const,
            checks: result.checks,
          };
        }

        return {
          status: "ok" as const,
          checks: result.checks,
        };
      },
      {
        response: {
          200: t.Object({
            status: t.Literal("ok"),
            checks: ReadinessChecksSchema,
          }),
          503: t.Object({
            status: t.Literal("error"),
            code: t.Literal("SERVICE_UNAVAILABLE"),
            checks: ReadinessChecksSchema,
          }),
        },
        detail: {
          tags: ["System"],
          summary: "Dependency readiness check (MySQL, Redis, MinIO)",
        },
      },
    );
}
