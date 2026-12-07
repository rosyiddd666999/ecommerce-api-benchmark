import { Elysia } from "elysia";
import { NotFoundAppError } from "../errors/app-error";
import {
  type MetricsRegistry,
  normalizeHttpRouteLabel,
} from "../metrics/registry";

const NS_PER_SECOND = 1_000_000_000;
const requestTimingByRequest = new WeakMap<Request, bigint>();

export interface MetricsPluginOptions {
  metrics: MetricsRegistry;
  enabled: boolean;
}

function resolveNumericStatus(
  rawStatus: number | string | undefined,
  responseValue?: unknown,
): number {
  if (responseValue instanceof Response) {
    return responseValue.status;
  }
  return typeof rawStatus === "number" ? rawStatus : 200;
}

/**
 * Finalize in-flight gauge and record normalized HTTP request count & duration once per request.
 */
export function finalizeHttpRequestMetrics(
  metrics: MetricsRegistry,
  request: Request,
  route: string | undefined,
  status: number,
): void {
  const startedAtNs = requestTimingByRequest.get(request);
  if (startedAtNs === undefined) {
    return;
  }

  requestTimingByRequest.delete(request);
  metrics.decrementInFlight();

  const elapsedNs = Number(process.hrtime.bigint() - startedAtNs);
  metrics.recordHttpRequest({
    method: request.method,
    route: normalizeHttpRouteLabel(route, status),
    status,
    durationSeconds: Math.max(0, elapsedNs / NS_PER_SECOND),
  });
}

/**
 * Instrument global HTTP request latency/counters and expose Prometheus GET /metrics when enabled.
 */
export function createMetricsPlugin(options: MetricsPluginOptions) {
  return new Elysia({ name: "metrics-plugin" })
    .onRequest(({ request }) => {
      if (!requestTimingByRequest.has(request)) {
        requestTimingByRequest.set(request, process.hrtime.bigint());
        options.metrics.incrementInFlight();
      }
    })
    .onAfterHandle(
      { as: "global" },
      ({ request, route, set, responseValue }) => {
        finalizeHttpRequestMetrics(
          options.metrics,
          request,
          route,
          resolveNumericStatus(set.status, responseValue),
        );
      },
    )
    .onAfterResponse({ as: "global" }, ({ request, route, set }) => {
      finalizeHttpRequestMetrics(
        options.metrics,
        request,
        route,
        resolveNumericStatus(set.status),
      );
    })
    .get(
      "/metrics",
      async () => {
        if (!options.enabled) {
          throw new NotFoundAppError("Route not found");
        }

        const payload = await options.metrics.collect();
        return new Response(payload, {
          status: 200,
          headers: {
            "content-type": options.metrics.contentType,
          },
        });
      },
      {
        detail: {
          hide: true,
        },
      },
    );
}
