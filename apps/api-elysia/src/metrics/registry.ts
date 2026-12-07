import type { Pool } from "mysql2/promise";
import {
  Counter,
  collectDefaultMetrics,
  Gauge,
  Histogram,
  Registry,
} from "prom-client";
import type { QueueDepthMetric } from "../async/queues";

export interface DbPoolSnapshot {
  total: number;
  active: number;
  idle: number;
  queued: number;
}

export interface DependencyHealthSnapshot {
  mysql: boolean;
  redis: boolean;
}

export interface MetricsCollectors {
  inspectDbPool?: () => DbPoolSnapshot | Promise<DbPoolSnapshot>;
  inspectDependencies?: () => Promise<DependencyHealthSnapshot>;
  inspectQueues?: () => Promise<QueueDepthMetric[]>;
}

export interface MetricsRegistryOptions {
  collectDefaultMetrics?: boolean;
  collectors?: MetricsCollectors;
}

export interface HttpRequestMetricInput {
  method: string;
  route: string;
  status: number;
  durationSeconds: number;
}

export interface MetricsRegistry {
  readonly register: Registry;
  readonly contentType: string;
  incrementInFlight(): void;
  decrementInFlight(): void;
  recordHttpRequest(input: HttpRequestMetricInput): void;
  recordCacheEvent(event: "hit" | "miss", scope: "list" | "detail"): void;
  collect(): Promise<string>;
}

export const DOCUMENTED_METRIC_NAMES = [
  "http_requests_total",
  "http_request_duration_seconds",
  "http_requests_in_flight",
  "cache_hits_total",
  "cache_misses_total",
  "db_pool_connections",
  "dependency_up",
  "queue_jobs_count",
] as const;

/**
 * Inspect internal mysql2 pool counters defensively.
 */
export function readMySqlPoolStats(pool: Pool): DbPoolSnapshot {
  const internal = (
    pool as unknown as {
      pool?: {
        _allConnections?: unknown[];
        _freeConnections?: unknown[];
        _connectionQueue?: unknown[];
      };
    }
  ).pool;

  const total = internal?._allConnections?.length ?? 0;
  const idle = internal?._freeConnections?.length ?? 0;
  const queued = internal?._connectionQueue?.length ?? 0;
  const active = Math.max(0, total - idle);

  return { total, active, idle, queued };
}

/**
 * Normalize Elysia matched route pattern for low-cardinality Prometheus labels.
 */
export function normalizeHttpRouteLabel(
  routePattern: string | undefined,
  status: number,
): string {
  if (routePattern && routePattern.length > 0 && routePattern !== "/*") {
    return routePattern.length > 1 && routePattern.endsWith("/")
      ? routePattern.slice(0, -1)
      : routePattern;
  }
  if (status === 404) {
    return "unmatched";
  }
  return "unknown";
}

/**
 * Create an isolated Prometheus MetricsRegistry collecting HTTP, cache, DB, Redis, and BullMQ metrics.
 */
export function createMetricsRegistry(
  options: MetricsRegistryOptions = {},
): MetricsRegistry {
  const register = new Registry();

  if (options.collectDefaultMetrics ?? true) {
    collectDefaultMetrics({ register });
  }

  const httpRequestsTotal = new Counter({
    name: "http_requests_total",
    help: "Total HTTP requests processed by normalized route and status code",
    labelNames: ["method", "route", "status"] as const,
    registers: [register],
  });

  const httpRequestDurationSeconds = new Histogram({
    name: "http_request_duration_seconds",
    help: "HTTP request latency distribution in seconds",
    labelNames: ["method", "route", "status"] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [register],
  });

  const httpRequestsInFlight = new Gauge({
    name: "http_requests_in_flight",
    help: "Number of HTTP requests currently being processed",
    registers: [register],
  });

  const cacheHitsTotal = new Counter({
    name: "cache_hits_total",
    help: "Total catalog cache hits by cache scope",
    labelNames: ["scope"] as const,
    registers: [register],
  });

  const cacheMissesTotal = new Counter({
    name: "cache_misses_total",
    help: "Total catalog cache misses by cache scope",
    labelNames: ["scope"] as const,
    registers: [register],
  });

  const dbPoolConnections = new Gauge({
    name: "db_pool_connections",
    help: "MySQL connection pool counts by state",
    labelNames: ["state"] as const,
    registers: [register],
  });

  const dependencyUp = new Gauge({
    name: "dependency_up",
    help: "Readiness status of core infrastructure dependencies (1 = up, 0 = down)",
    labelNames: ["dependency"] as const,
    registers: [register],
  });

  const queueJobsCount = new Gauge({
    name: "queue_jobs_count",
    help: "Current BullMQ job count by queue and state",
    labelNames: ["queue", "state"] as const,
    registers: [register],
  });

  const collectors = options.collectors;

  return {
    register,
    contentType: register.contentType,

    incrementInFlight(): void {
      httpRequestsInFlight.inc();
    },

    decrementInFlight(): void {
      httpRequestsInFlight.dec();
    },

    recordHttpRequest(input: HttpRequestMetricInput): void {
      const labels = {
        method: input.method.toUpperCase(),
        route: input.route,
        status: String(input.status),
      };
      httpRequestsTotal.inc(labels);
      httpRequestDurationSeconds.observe(
        labels,
        Math.max(0, input.durationSeconds),
      );
    },

    recordCacheEvent(event: "hit" | "miss", scope: "list" | "detail"): void {
      if (event === "hit") {
        cacheHitsTotal.inc({ scope });
      } else {
        cacheMissesTotal.inc({ scope });
      }
    },

    async collect(): Promise<string> {
      const tasks: Promise<void>[] = [];

      if (collectors?.inspectDbPool) {
        tasks.push(
          Promise.resolve(collectors.inspectDbPool()).then((poolStats) => {
            dbPoolConnections.set({ state: "total" }, poolStats.total);
            dbPoolConnections.set({ state: "active" }, poolStats.active);
            dbPoolConnections.set({ state: "idle" }, poolStats.idle);
            dbPoolConnections.set({ state: "queued" }, poolStats.queued);
          }),
        );
      }

      if (collectors?.inspectDependencies) {
        tasks.push(
          collectors.inspectDependencies().then((deps) => {
            dependencyUp.set({ dependency: "mysql" }, deps.mysql ? 1 : 0);
            dependencyUp.set({ dependency: "redis" }, deps.redis ? 1 : 0);
          }),
        );
      }

      if (collectors?.inspectQueues) {
        tasks.push(
          collectors.inspectQueues().then((queues) => {
            for (const q of queues) {
              queueJobsCount.set(
                { queue: q.queue, state: "waiting" },
                q.waiting,
              );
              queueJobsCount.set({ queue: q.queue, state: "active" }, q.active);
              queueJobsCount.set(
                { queue: q.queue, state: "delayed" },
                q.delayed,
              );
              queueJobsCount.set({ queue: q.queue, state: "failed" }, q.failed);
              queueJobsCount.set(
                { queue: q.queue, state: "completed" },
                q.completed,
              );
            }
          }),
        );
      }

      if (tasks.length > 0) {
        await Promise.allSettled(tasks);
      }

      return register.metrics();
    },
  };
}
