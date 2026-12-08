import { describe, expect, it } from "bun:test";
import {
  aggregateBenchmarkMeta,
  type BenchmarkMetaJson,
  renderResultsCsv,
  renderSummaryMarkdown,
  renderTrackASvgChart,
  renderTrackBSvgChart,
} from "./aggregate-lib";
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

  it("aggregates Track A/B meta into CSV, SVG charts, and summary Markdown", () => {
    const sampleMeta: BenchmarkMetaJson = {
      generatedAt: "2026-12-08T06:00:00.000Z",
      commitSha: "abcdef123456",
      gitDirty: false,
      topology: "co-located",
      hardware: {
        hostname: "host",
        cpuModel: "Test CPU",
        cpuCount: 8,
        totalMemoryBytes: 8 * 1024 ** 3,
        dockerVersion: "Docker 29",
        k6Image: "grafana/k6:0.54.0",
        containerLimits: {
          app: { cpus: 2, mem: "1g" },
          mysql: {
            cpus: 1.5,
            mem: "2g",
            bufferPoolSize: "512M",
            maxConnections: 100,
          },
          redis: { cpus: 0.25, mem: "256m" },
          k6: { cpus: 1 },
        },
      },
      protocol: {
        runs: 3,
        duration: "60s",
        warmupDuration: "20s",
        cooldownSec: 20,
        readRate: 855,
        writeRate: 200,
        healthRate: 1694,
        trackBRateLimits: { RATE_LIMIT_ENABLED: true },
        seed: 42,
        scenarioOrder: { read: ["rust-axum", "elysia-raw"] },
      },
      apps: {
        "rust-axum": {
          buildTimeMs: 2500,
          imageSizeBytes: 140 * 1024 ** 2,
          imageSizeMb: 140,
          loc: { files: 6, nonEmptyLines: 1200 },
          coldStartMs: [950, 960, 970],
        },
        "elysia-raw": {
          buildTimeMs: 2100,
          imageSizeBytes: 412 * 1024 ** 2,
          imageSizeMb: 412,
          loc: { files: 4, nonEmptyLines: 900 },
          coldStartMs: [1050, 1060, 1070],
        },
        "elysia-prod-warm": {
          buildTimeMs: 2200,
          imageSizeBytes: 413 * 1024 ** 2,
          imageSizeMb: 413,
          loc: { files: 71, nonEmptyLines: 13500 },
          coldStartMs: [1370],
        },
      },
      runs: [
        {
          appId: "rust-axum",
          track: "A",
          scenario: "read",
          run: 1,
          targetRate: 855,
          duration: "60s",
          coldStartMs: 950,
          rps: 855,
          requestsTotal: 51300,
          errorRatePct: 0,
          p50Ms: 0.7,
          p95Ms: 1.0,
          p99Ms: 20,
          avgMs: 0.8,
          minMs: 0.2,
          maxMs: 30,
          avgCpuPct: 35,
          peakMemMb: 8,
          mysqlThreadsConnected: 11,
          redisCacheStats: null,
          summaryFile: "rust-axum-read-run1.json",
        },
        {
          appId: "elysia-prod-warm",
          track: "B",
          scenario: "read",
          run: 1,
          targetRate: 855,
          duration: "60s",
          coldStartMs: 1370,
          rps: 854.9,
          requestsTotal: 51294,
          errorRatePct: 0,
          p50Ms: 0.85,
          p95Ms: 2.1,
          p99Ms: 50,
          avgMs: 0.9,
          minMs: 0.2,
          maxMs: 70,
          avgCpuPct: 65,
          peakMemMb: 104,
          mysqlThreadsConnected: 11,
          redisCacheStats: {
            keyspaceHits: 100,
            keyspaceMisses: 100,
            hitRatioPct: 50,
          },
          summaryFile: "elysia-prod-warm-read-run1.json",
        },
      ],
    };

    const summary = aggregateBenchmarkMeta(sampleMeta);
    expect(summary.rows).toHaveLength(2);
    expect(summary.rows[0]?.appId).toBe("rust-axum");
    expect(renderResultsCsv(summary)).toContain(
      "read,rust-axum,A,855,1,855.00",
    );
    expect(renderTrackASvgChart(summary)).toContain("<svg");
    expect(renderTrackBSvgChart(summary)).toContain("Track B Benchmark");
    expect(renderSummaryMarkdown(summary)).toContain("Benchmark Summary");
  });
});
