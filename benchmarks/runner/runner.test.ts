import { describe, expect, it } from "bun:test";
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
});
