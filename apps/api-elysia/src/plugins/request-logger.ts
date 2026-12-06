import { Elysia } from "elysia";
import { resolveClientIp } from "../http/client-ip";
import { getRequestId } from "../http/request-id";
import type { AppLogger } from "../logging/logger";

const requestStartByRequest = new WeakMap<Request, number>();

export interface RequestLoggerPluginOptions {
  logger: AppLogger;
  trustProxy?: boolean;
}

function resolveNumericStatus(rawStatus: number | string | undefined): number {
  return typeof rawStatus === "number" ? rawStatus : 200;
}

/**
 * Attach X-Request-Id propagation, request-scoped child logger, and completion logging.
 */
export function createRequestLoggerPlugin(options: RequestLoggerPluginOptions) {
  const trustProxy = options.trustProxy ?? false;

  return new Elysia({ name: "request-logger-plugin" })
    .onRequest(({ request, set }) => {
      const requestId = getRequestId(request);
      set.headers["x-request-id"] = requestId;
      requestStartByRequest.set(request, performance.now());
    })
    .derive({ as: "global" }, ({ request }) => {
      const requestId = getRequestId(request);
      return {
        requestId,
        log: options.logger.child({ request_id: requestId }),
      };
    })
    .onAfterHandle({ as: "global" }, ({ request, set }) => {
      set.headers["x-request-id"] = getRequestId(request);
    })
    .onAfterResponse({ as: "global" }, ({ request, set, server }) => {
      const requestId = getRequestId(request);
      const startedAt = requestStartByRequest.get(request);
      const durationMs =
        startedAt !== undefined
          ? Math.round((performance.now() - startedAt) * 100) / 100
          : 0;

      const status = resolveNumericStatus(set.status);
      const url = new URL(request.url);
      const socketAddress = server?.requestIP(request)?.address;
      const ip = resolveClientIp(request, socketAddress, trustProxy);

      const logPayload = {
        request_id: requestId,
        method: request.method,
        path: url.pathname,
        status,
        duration_ms: durationMs,
        ip,
      };

      if (status >= 500) {
        options.logger.error(logPayload, "request completed");
      } else if (status >= 400) {
        options.logger.warn(logPayload, "request completed");
      } else {
        options.logger.info(logPayload, "request completed");
      }
    });
}
