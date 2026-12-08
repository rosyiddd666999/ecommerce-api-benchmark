import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

export interface K6RunMetrics {
  rps: number;
  requestsTotal: number;
  errorRatePct: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  avgMs: number;
  minMs: number;
  maxMs: number;
}

export interface DockerStatsSample {
  timestamp: string;
  cpuPct: number;
  memUsedBytes: number;
  memLimitBytes: number;
}

export interface AggregatedStats {
  median: number;
  min: number;
  max: number;
  variancePct: number;
}

export function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

export function summarizeSeries(values: number[]): AggregatedStats {
  if (values.length === 0) {
    return { median: 0, min: 0, max: 0, variancePct: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? (sorted[mid] ?? 0)
      : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  const min = sorted[0] ?? 0;
  const max = sorted[sorted.length - 1] ?? 0;
  const variancePct = median > 0 ? round2(((max - min) / median) * 100) : 0;

  return {
    median: round2(median),
    min: round2(min),
    max: round2(max),
    variancePct,
  };
}

function readMetricValues(
  metrics: Record<string, unknown>,
  key: string,
): Record<string, number> {
  const entry = metrics[key];
  if (typeof entry !== "object" || entry === null) {
    return {};
  }
  const obj = entry as Record<string, unknown>;
  if (typeof obj.values === "object" && obj.values !== null) {
    return obj.values as Record<string, number>;
  }
  return obj as Record<string, number>;
}

export function parseK6SummaryJson(raw: unknown): K6RunMetrics {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Invalid k6 summary JSON: expected object");
  }
  const root = raw as Record<string, unknown>;
  const metrics =
    typeof root.metrics === "object" && root.metrics !== null
      ? (root.metrics as Record<string, unknown>)
      : {};

  const reqs = readMetricValues(metrics, "http_reqs");
  const failed = readMetricValues(metrics, "http_req_failed");
  const duration = readMetricValues(metrics, "http_req_duration");

  const failedRate =
    failed.rate ??
    failed.value ??
    (typeof failed.passes === "number" && reqs.count
      ? failed.passes / reqs.count
      : 0);

  return {
    rps: round2(Number(reqs.rate ?? 0)),
    requestsTotal: Number(reqs.count ?? 0),
    errorRatePct: round2(Number(failedRate) * 100),
    p50Ms: round2(Number(duration["p(50)"] ?? duration.med ?? 0)),
    p95Ms: round2(Number(duration["p(95)"] ?? 0)),
    p99Ms: round2(Number(duration["p(99)"] ?? duration.max ?? 0)),
    avgMs: round2(Number(duration.avg ?? 0)),
    minMs: round2(Number(duration.min ?? 0)),
    maxMs: round2(Number(duration.max ?? 0)),
  };
}

export function parseMemoryToBytes(raw: string): number {
  const match = raw
    .trim()
    .match(/^([0-9]+(?:\.[0-9]+)?)\s*(B|KiB|MiB|GiB|KB|MB|GB|kB)?$/i);
  if (!match) {
    return 0;
  }
  const num = Number(match[1]);
  const unit = (match[2] ?? "B").toLowerCase();
  const multipliers: Record<string, number> = {
    b: 1,
    kb: 1_000,
    mb: 1_000_000,
    gb: 1_000_000_000,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
  };
  return Math.round(num * (multipliers[unit] ?? 1));
}

export function parseDockerStatsLine(
  line: string,
  timestamp = new Date().toISOString(),
): DockerStatsSample | null {
  const parts = line.trim().split("|");
  if (parts.length < 2) {
    return null;
  }
  const cpuStr = (parts[0] ?? "").replace("%", "").trim();
  const memParts = (parts[1] ?? "").split("/");
  const cpuPct = Number.parseFloat(cpuStr);
  if (!Number.isFinite(cpuPct)) {
    return null;
  }
  const memUsedBytes = parseMemoryToBytes(memParts[0] ?? "0B");
  const memLimitBytes = parseMemoryToBytes(memParts[1] ?? "0B");

  return {
    timestamp,
    cpuPct: round2(cpuPct),
    memUsedBytes,
    memLimitBytes,
  };
}

export function shuffleWithSeed<T>(items: readonly T[], seed: number): T[] {
  const copy = [...items];
  let state = seed >>> 0;
  const nextRand = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = copy[i] as T;
    copy[i] = copy[j] as T;
    copy[j] = tmp;
  }
  return copy;
}

const SOURCE_EXTENSIONS = new Set([".ts", ".py", ".rs"]);
const IGNORED_DIRS = new Set([
  "node_modules",
  ".venv",
  "target",
  "dist",
  "__pycache__",
  "tests",
  "test",
]);

export function countSourceLoc(dirPath: string): {
  files: number;
  nonEmptyLines: number;
} {
  let files = 0;
  let nonEmptyLines = 0;

  function walk(current: string) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && SOURCE_EXTENSIONS.has(extname(entry.name))) {
        files += 1;
        const lines = readFileSync(fullPath, "utf-8").split("\n");
        for (const line of lines) {
          if (line.trim().length > 0) {
            nonEmptyLines += 1;
          }
        }
      }
    }
  }

  walk(dirPath);
  return { files, nonEmptyLines };
}

export function parseRedisInfoStats(infoOutput: string): {
  keyspaceHits: number;
  keyspaceMisses: number;
  hitRatioPct: number;
} {
  const hitsMatch = infoOutput.match(/^keyspace_hits:(\d+)/m);
  const missesMatch = infoOutput.match(/^keyspace_misses:(\d+)/m);
  const hits = Number(hitsMatch?.[1] ?? 0);
  const misses = Number(missesMatch?.[1] ?? 0);
  const total = hits + misses;
  return {
    keyspaceHits: hits,
    keyspaceMisses: misses,
    hitRatioPct: total > 0 ? round2((hits / total) * 100) : 0,
  };
}
