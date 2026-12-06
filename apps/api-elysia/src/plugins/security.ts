import { cors } from "@elysiajs/cors";
import { Elysia } from "elysia";

export interface SecurityPluginOptions {
  allowedOrigins: string[];
}

export function applySecurityHeaders(
  headers: Record<string, string | number | undefined>,
): void {
  headers["x-content-type-options"] = "nosniff";
  headers["x-frame-options"] = "DENY";
  headers["referrer-policy"] = "strict-origin-when-cross-origin";
}

export function createSecurityPlugin(options: SecurityPluginOptions) {
  const allowedSet = new Set(options.allowedOrigins);

  return new Elysia({ name: "security-plugin" })
    .use(
      cors({
        origin: (request) => {
          const origin = request.headers.get("origin");
          return origin !== null && allowedSet.has(origin);
        },
        credentials: true,
        methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
        allowedHeaders: [
          "Authorization",
          "Content-Type",
          "Idempotency-Key",
          "X-Request-Id",
        ],
        exposeHeaders: [
          "X-Request-Id",
          "X-RateLimit-Limit",
          "X-RateLimit-Remaining",
          "X-RateLimit-Reset",
          "Retry-After",
        ],
        maxAge: 600,
      }),
    )
    .onAfterHandle({ as: "global" }, ({ set }) => {
      applySecurityHeaders(set.headers);
    });
}
