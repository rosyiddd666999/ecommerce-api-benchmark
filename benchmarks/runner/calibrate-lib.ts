import { round2 } from "./lib";

export interface CalibrationStageSummary {
  stageIndex: number;
  targetRate: number;
  achievedRps: number;
  requestCount: number;
  errorRatePct: number;
  p95Ms: number;
  withinSlo: boolean;
}

export interface CalibrationResult {
  target: "read" | "write" | "health";
  stages: CalibrationStageSummary[];
  maxSustainableRateR: number;
  recommendedFixedRate: number;
}

export function buildRampStageTargets(
  startRate: number,
  maxRate: number,
  steps: number,
): number[] {
  const count = Math.max(1, steps);
  const targets: number[] = [];
  for (let i = 1; i <= count; i += 1) {
    const ratio = i / count;
    targets.push(
      Math.max(1, Math.round(startRate + (maxRate - startRate) * ratio)),
    );
  }
  return targets;
}

function computePercentile(sorted: number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx] ?? 0;
}

export function analyzeK6RampNdjson(params: {
  ndjson: string;
  target: "read" | "write" | "health";
  startRate: number;
  maxRate: number;
  steps: number;
  stageSeconds: number;
  p95LimitMs?: number;
  maxErrorPct?: number;
  capFixedRate?: number;
}): CalibrationResult {
  const p95LimitMs = params.p95LimitMs ?? 200;
  const maxErrorPct = params.maxErrorPct ?? 1;
  const targets = buildRampStageTargets(
    params.startRate,
    params.maxRate,
    params.steps,
  );

  interface Bucket {
    durations: number[];
    reqs: number;
    failures: number;
  }
  const buckets: Bucket[] = targets.map(() => ({
    durations: [],
    reqs: 0,
    failures: 0,
  }));

  let startTimeMs: number | null = null;
  for (const line of params.ndjson.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    let parsed: {
      type?: string;
      metric?: string;
      data?: { time?: string; value?: number };
    };
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (parsed.type !== "Point" || !parsed.data?.time) {
      continue;
    }
    if (
      parsed.metric !== "http_req_duration" &&
      parsed.metric !== "http_req_failed"
    ) {
      continue;
    }

    const ts = Date.parse(parsed.data.time);
    if (!Number.isFinite(ts)) {
      continue;
    }
    if (startTimeMs === null) {
      startTimeMs = ts;
    }
    const elapsedSec = Math.max(0, (ts - startTimeMs) / 1000);
    const idx = Math.min(
      targets.length - 1,
      Math.floor(elapsedSec / params.stageSeconds),
    );
    const bucket = buckets[idx];
    if (!bucket) {
      continue;
    }
    const val = Number(parsed.data.value ?? 0);
    if (parsed.metric === "http_req_duration") {
      bucket.durations.push(val);
    } else if (parsed.metric === "http_req_failed") {
      bucket.reqs += 1;
      if (val >= 1) {
        bucket.failures += 1;
      }
    }
  }

  const stages: CalibrationStageSummary[] = targets.map((targetRate, idx) => {
    const b = buckets[idx] ?? { durations: [], reqs: 0, failures: 0 };
    const sorted = [...b.durations].sort((a, bVal) => a - bVal);
    const p95Ms = round2(computePercentile(sorted, 95));
    const reqCount = b.reqs > 0 ? b.reqs : b.durations.length;
    const errorRatePct =
      reqCount > 0 ? round2((b.failures / reqCount) * 100) : 100;
    const achievedRps = round2(reqCount / params.stageSeconds);
    const withinSlo =
      reqCount > 0 && p95Ms <= p95LimitMs && errorRatePct < maxErrorPct;

    return {
      stageIndex: idx + 1,
      targetRate,
      achievedRps,
      requestCount: reqCount,
      errorRatePct,
      p95Ms,
      withinSlo,
    };
  });

  // Highest contiguous or overall achieved sustainable stage meeting SLO.
  let maxSustainableRateR = params.startRate;
  for (const s of stages) {
    if (s.withinSlo) {
      maxSustainableRateR = Math.max(
        maxSustainableRateR,
        Math.round(
          Math.min(
            s.targetRate,
            s.achievedRps > 0 ? s.achievedRps : s.targetRate,
          ),
        ),
      );
    }
  }

  let recommendedFixedRate = Math.max(
    10,
    Math.round(maxSustainableRateR * 0.6),
  );
  if (params.capFixedRate !== undefined) {
    recommendedFixedRate = Math.min(params.capFixedRate, recommendedFixedRate);
  }

  return {
    target: params.target,
    stages,
    maxSustainableRateR,
    recommendedFixedRate,
  };
}
