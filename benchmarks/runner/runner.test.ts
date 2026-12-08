import { describe, expect, it } from "bun:test";
import { analyzeK6RampNdjson } from "./calibrate-lib";
import {
  parseDockerStatsLine,
  parseK6SummaryJson,
  parseMemoryToBytes,
  parseRedisInfoStats,
  shuffleWithSeed,
  summarizeSeries,
} from "./lib";

describe("Benchmark runner helpers", () => {
  it("computes median, min, max, and spread variance cleanly", () => {
    expect(summarizeSeries([100, 110, 105])).toEqual({
      median: 105,
      min: 100,
      max: 110,
      variancePct: 9.52,
    });
    expect(summarizeSeries([10, 20])).toEqual({
      median: 15,
      min: 10,
      max: 20,
      variancePct: 66.67,
    });
  });

  it("parses k6 --summary-export metrics", () => {
    const parsed = parseK6SummaryJson({
      metrics: {
        http_reqs: { values: { count: 36000, rate: 300.123 } },
        http_req_failed: { values: { rate: 0.0025 } },
        http_req_duration: {
          values: {
            avg: 4.12,
            min: 0.85,
            med: 3.4,
            max: 42.1,
            "p(95)": 9.81,
            "p(99)": 18.44,
          },
        },
      },
    });

    expect(parsed).toEqual({
      rps: 300.12,
      requestsTotal: 36000,
      errorRatePct: 0.25,
      p50Ms: 3.4,
      p95Ms: 9.81,
      p99Ms: 18.44,
      avgMs: 4.12,
      minMs: 0.85,
      maxMs: 42.1,
    });
  });

  it("parses docker stats memory and CPU lines", () => {
    expect(parseMemoryToBytes("128MiB")).toBe(128 * 1024 * 1024);
    expect(parseMemoryToBytes("1.5GiB")).toBe(Math.round(1.5 * 1024 ** 3));

    const sample = parseDockerStatsLine("45.23%|142.5MiB / 1GiB", "t0");
    expect(sample).toEqual({
      timestamp: "t0",
      cpuPct: 45.23,
      memUsedBytes: Math.round(142.5 * 1024 ** 2),
      memLimitBytes: 1024 ** 3,
    });
  });

  it("parses Redis INFO stats hit ratio and shuffles deterministically", () => {
    expect(
      parseRedisInfoStats("keyspace_hits:950\r\nkeyspace_misses:50\r\n"),
    ).toEqual({
      keyspaceHits: 950,
      keyspaceMisses: 50,
      hitRatioPct: 95,
    });

    const a = shuffleWithSeed(["a", "b", "c", "d"], 123);
    const b = shuffleWithSeed(["a", "b", "c", "d"], 123);
    expect(a).toEqual(b);
    expect(a.sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("extracts sustainable R and 0.6*R fixed rates from k6 ramp NDJSON", () => {
    const t0 = Date.parse("2026-12-08T00:00:00.000Z");
    const lines: string[] = [];
    // Stage 1 (0..10s, target=500): low latency, zero error
    for (let i = 0; i < 100; i += 1) {
      const ts = new Date(t0 + i * 90).toISOString();
      lines.push(
        JSON.stringify({
          type: "Point",
          metric: "http_req_duration",
          data: { time: ts, value: 12 },
        }),
      );
      lines.push(
        JSON.stringify({
          type: "Point",
          metric: "http_req_failed",
          data: { time: ts, value: 0 },
        }),
      );
    }
    // Stage 2 (10..20s, target=1000): p95 > 200ms
    for (let i = 0; i < 100; i += 1) {
      const ts = new Date(t0 + 10_500 + i * 90).toISOString();
      lines.push(
        JSON.stringify({
          type: "Point",
          metric: "http_req_duration",
          data: { time: ts, value: 350 },
        }),
      );
      lines.push(
        JSON.stringify({
          type: "Point",
          metric: "http_req_failed",
          data: { time: ts, value: 0 },
        }),
      );
    }

    const res = analyzeK6RampNdjson({
      ndjson: lines.join("\n"),
      target: "read",
      startRate: 0,
      maxRate: 1000,
      steps: 2,
      stageSeconds: 10,
    });
    expect(res.stages[0]?.withinSlo).toBe(true);
    expect(res.stages[1]?.withinSlo).toBe(false);
    expect(res.maxSustainableRateR).toBe(10); // 100 reqs / 10s = 10 achievedRps
    expect(res.recommendedFixedRate).toBe(10);
  });
});
