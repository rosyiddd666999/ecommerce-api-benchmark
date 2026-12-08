import { type AggregatedStats, round2, summarizeSeries } from "./lib";

export interface RawRunRecord {
  appId: string;
  track: "A" | "B";
  scenario: "health" | "read" | "write" | "hot";
  run: number;
  targetRate: number;
  duration: string;
  coldStartMs: number;
  rps: number;
  requestsTotal: number;
  errorRatePct: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  avgMs: number;
  minMs: number;
  maxMs: number;
  avgCpuPct: number;
  peakMemMb: number;
  mysqlThreadsConnected: number;
  redisCacheStats: {
    keyspaceHits: number;
    keyspaceMisses: number;
    hitRatioPct: number;
  } | null;
  summaryFile: string;
}

export interface RawAppBuildMeta {
  buildTimeMs: number;
  imageSizeBytes: number;
  imageSizeMb: number;
  loc: { files: number; nonEmptyLines: number };
  coldStartMs: number[];
}

export interface BenchmarkMetaJson {
  generatedAt: string;
  commitSha: string;
  gitDirty: boolean;
  topology: string;
  hardware: {
    hostname: string;
    cpuModel: string;
    cpuCount: number;
    totalMemoryBytes: number;
    dockerVersion: string;
    k6Image: string;
    containerLimits: {
      app: { cpus: number; mem: string };
      mysql: {
        cpus: number;
        mem: string;
        bufferPoolSize: string;
        maxConnections: number;
      };
      redis: { cpus: number; mem: string };
      k6: { cpus: number };
    };
  };
  protocol: {
    runs: number;
    duration: string;
    warmupDuration: string;
    cooldownSec: number;
    readRate: number;
    writeRate: number;
    healthRate: number;
    trackBRateLimits: Record<string, number | boolean>;
    seed: number;
    scenarioOrder: Record<string, string[]>;
  };
  apps: Record<string, RawAppBuildMeta>;
  runs: RawRunRecord[];
}

export interface AggregatedScenarioRow {
  scenario: "health" | "read" | "write" | "hot";
  appId: string;
  track: "A" | "B";
  targetRate: number;
  runsCount: number;
  rps: AggregatedStats;
  p50Ms: AggregatedStats;
  p95Ms: AggregatedStats;
  p99Ms: AggregatedStats;
  errorRatePct: AggregatedStats;
  cpuPct: AggregatedStats;
  peakMemMb: number;
  coldStartMedianMs: number;
  mysqlThreadsMedian: number;
  redisHitRatioMedianPct: number | null;
  imageSizeMb: number;
  locFiles: number;
  locLines: number;
}

export interface BenchmarkSummaryReport {
  generatedAt: string;
  commitSha: string;
  topology: string;
  hardware: BenchmarkMetaJson["hardware"];
  protocol: BenchmarkMetaJson["protocol"];
  rows: AggregatedScenarioRow[];
}

const SCENARIO_ORDER = ["health", "read", "write", "hot"] as const;
const APP_DISPLAY_ORDER = [
  "rust-axum",
  "elysia-raw",
  "fastapi",
  "elysia-prod-warm",
  "elysia-prod-cold",
];

export function aggregateBenchmarkMeta(
  meta: BenchmarkMetaJson,
): BenchmarkSummaryReport {
  const grouped = new Map<string, RawRunRecord[]>();
  for (const run of meta.runs) {
    const key = `${run.scenario}:${run.appId}`;
    const list = grouped.get(key) ?? [];
    list.push(run);
    grouped.set(key, list);
  }

  const rows: AggregatedScenarioRow[] = [];
  for (const [, runs] of grouped) {
    const first = runs[0];
    if (!first) {
      continue;
    }
    const build = meta.apps[first.appId];
    const redisValues = runs
      .map((r) => r.redisCacheStats?.hitRatioPct)
      .filter((v): v is number => typeof v === "number");

    rows.push({
      scenario: first.scenario,
      appId: first.appId,
      track: first.track,
      targetRate: first.targetRate,
      runsCount: runs.length,
      rps: summarizeSeries(runs.map((r) => r.rps)),
      p50Ms: summarizeSeries(runs.map((r) => r.p50Ms)),
      p95Ms: summarizeSeries(runs.map((r) => r.p95Ms)),
      p99Ms: summarizeSeries(runs.map((r) => r.p99Ms)),
      errorRatePct: summarizeSeries(runs.map((r) => r.errorRatePct)),
      cpuPct: summarizeSeries(runs.map((r) => r.avgCpuPct)),
      peakMemMb: round2(Math.max(...runs.map((r) => r.peakMemMb))),
      coldStartMedianMs: summarizeSeries(
        build?.coldStartMs.length
          ? build.coldStartMs
          : runs.map((r) => r.coldStartMs),
      ).median,
      mysqlThreadsMedian: summarizeSeries(
        runs.map((r) => r.mysqlThreadsConnected),
      ).median,
      redisHitRatioMedianPct:
        redisValues.length > 0 ? summarizeSeries(redisValues).median : null,
      imageSizeMb: build?.imageSizeMb ?? 0,
      locFiles: build?.loc.files ?? 0,
      locLines: build?.loc.nonEmptyLines ?? 0,
    });
  }

  rows.sort((a, b) => {
    const sDiff =
      SCENARIO_ORDER.indexOf(a.scenario) - SCENARIO_ORDER.indexOf(b.scenario);
    if (sDiff !== 0) {
      return sDiff;
    }
    return (
      APP_DISPLAY_ORDER.indexOf(a.appId) - APP_DISPLAY_ORDER.indexOf(b.appId)
    );
  });

  return {
    generatedAt: meta.generatedAt,
    commitSha: meta.commitSha,
    topology: meta.topology,
    hardware: meta.hardware,
    protocol: meta.protocol,
    rows,
  };
}

export function renderResultsCsv(summary: BenchmarkSummaryReport): string {
  const header = [
    "scenario",
    "app_id",
    "track",
    "target_rate_rps",
    "runs",
    "rps_median",
    "rps_min",
    "rps_max",
    "rps_variance_pct",
    "p50_median_ms",
    "p95_median_ms",
    "p95_min_ms",
    "p95_max_ms",
    "p99_median_ms",
    "error_rate_median_pct",
    "cpu_median_pct",
    "peak_mem_mb",
    "cold_start_median_ms",
    "image_size_mb",
    "loc_lines",
    "redis_hit_ratio_pct",
  ].join(",");

  const lines = summary.rows.map((r) =>
    [
      r.scenario,
      r.appId,
      r.track,
      r.targetRate,
      r.runsCount,
      r.rps.median.toFixed(2),
      r.rps.min.toFixed(2),
      r.rps.max.toFixed(2),
      r.rps.variancePct.toFixed(2),
      r.p50Ms.median.toFixed(2),
      r.p95Ms.median.toFixed(2),
      r.p95Ms.min.toFixed(2),
      r.p95Ms.max.toFixed(2),
      r.p99Ms.median.toFixed(2),
      r.errorRatePct.median.toFixed(2),
      r.cpuPct.median.toFixed(2),
      r.peakMemMb.toFixed(2),
      r.coldStartMedianMs.toFixed(2),
      r.imageSizeMb.toFixed(2),
      r.locLines,
      r.redisHitRatioMedianPct !== null
        ? r.redisHitRatioMedianPct.toFixed(2)
        : "",
    ].join(","),
  );

  return `${header}\n${lines.join("\n")}\n`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatMs(val: number): string {
  return val >= 1000 ? `${(val / 1000).toFixed(2)}s` : `${val.toFixed(2)}ms`;
}

export function renderTrackASvgChart(summary: BenchmarkSummaryReport): string {
  const trackAApps = ["rust-axum", "elysia-raw", "fastapi"] as const;
  const labels: Record<string, string> = {
    "rust-axum": "Rust Axum (SQLx)",
    "elysia-raw": "Elysia Raw (Bun + mysql2)",
    fastapi: "FastAPI (Granian + asyncmy)",
  };
  const colors: Record<string, string> = {
    "rust-axum": "#f97316",
    "elysia-raw": "#0ea5e9",
    fastapi: "#10b981",
  };

  const scenarios: Array<{
    key: "read" | "write" | "hot";
    title: string;
    targetRate: number;
  }> = [
    {
      key: "read",
      title: `Product List Read (Target: ${summary.protocol.readRate} req/s)`,
      targetRate: summary.protocol.readRate,
    },
    {
      key: "write",
      title: `Distributed Write (Target: ${summary.protocol.writeRate} req/s)`,
      targetRate: summary.protocol.writeRate,
    },
    {
      key: "hot",
      title: `Hot-Row Contention Write (Target: ${summary.protocol.writeRate} req/s)`,
      targetRate: summary.protocol.writeRate,
    },
  ];

  const width = 920;
  const panelGap = 18;
  const panelHeight = 136;
  const headerHeight = 90;
  const footerHeight = 46;
  const height =
    headerHeight + scenarios.length * (panelHeight + panelGap) + footerHeight;

  const barLeft = 225;
  const barMaxWidth = 420;

  const panelsSvg = scenarios
    .map((sc, sIdx) => {
      const y0 = headerHeight + sIdx * (panelHeight + panelGap);
      const rowsSvg = trackAApps
        .map((appId, aIdx) => {
          const row = summary.rows.find(
            (r) => r.scenario === sc.key && r.appId === appId,
          );
          const rps = row?.rps.median ?? 0;
          const p95 = row?.p95Ms.median ?? 0;
          const mem = row?.peakMemMb ?? 0;
          const ratio = Math.min(1, rps / Math.max(1, sc.targetRate));
          const barW = Math.max(4, round2(barMaxWidth * ratio));
          const ry = y0 + 38 + aIdx * 30;
          const color = colors[appId] ?? "#64748b";

          return `
    <text x="20" y="${ry + 14}" font-size="12.5" font-weight="600" fill="#1e293b">${escapeXml(labels[appId] ?? appId)}</text>
    <rect x="${barLeft}" y="${ry}" width="${barMaxWidth}" height="20" rx="5" fill="#e2e8f0" />
    <rect x="${barLeft}" y="${ry}" width="${barW}" height="20" rx="5" fill="${color}" />
    <text x="${barLeft + barMaxWidth + 12}" y="${ry + 14}" font-size="12" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" fill="#0f172a">${rps.toFixed(1)} RPS · p95 ${escapeXml(formatMs(p95))} · ${mem.toFixed(0)} MB</text>`;
        })
        .join("");

      return `
  <rect x="16" y="${y0}" width="${width - 32}" height="${panelHeight}" rx="10" fill="#ffffff" stroke="#e2e8f0" />
  <text x="28" y="${y0 + 23}" font-size="13.5" font-weight="700" fill="#0f172a">${escapeXml(sc.title)}</text>${rowsSvg}`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Track A Benchmark Comparison">
  <rect width="${width}" height="${height}" rx="12" fill="#f8fafc" />
  <text x="24" y="34" font-size="19" font-weight="700" fill="#0f172a">Track A Benchmark: Rust Axum vs Elysia Raw vs FastAPI</text>
  <text x="24" y="56" font-size="12.5" fill="#475569">Co-located Docker (2.0 CPU / 1 GB per app, MySQL 8.4 512M buffer pool, ${summary.protocol.runs} x ${summary.protocol.duration} runs, 1 worker/process)</text>
  <line x1="24" y1="70" x2="${width - 24}" y2="70" stroke="#e2e8f0" />
  ${panelsSvg}
  <text x="24" y="${height - 16}" font-size="11.5" fill="#64748b">Source: benchmarks/results (${escapeXml(summary.commitSha.slice(0, 7))}) · Bars show median achieved RPS vs target arrival rate; labels report p95 latency and peak RSS.</text>
</svg>
`;
}

export function renderTrackBSvgChart(summary: BenchmarkSummaryReport): string {
  const comparisons: Array<{
    title: string;
    scenario: "read" | "write" | "hot";
    appId: string;
    color: string;
  }> = [
    {
      title: "Read: Elysia Raw (MySQL)",
      scenario: "read",
      appId: "elysia-raw",
      color: "#0ea5e9",
    },
    {
      title: "Read: Elysia Prod (Cache Warm)",
      scenario: "read",
      appId: "elysia-prod-warm",
      color: "#6366f1",
    },
    {
      title: "Read: Elysia Prod (Cache Cold)",
      scenario: "read",
      appId: "elysia-prod-cold",
      color: "#8b5cf6",
    },
    {
      title: "Write Dist: Elysia Raw",
      scenario: "write",
      appId: "elysia-raw",
      color: "#0ea5e9",
    },
    {
      title: "Write Dist: Elysia Prod (Full Stack)",
      scenario: "write",
      appId: "elysia-prod-warm",
      color: "#6366f1",
    },
    {
      title: "Write Hot: Elysia Raw",
      scenario: "hot",
      appId: "elysia-raw",
      color: "#0ea5e9",
    },
    {
      title: "Write Hot: Elysia Prod (Full Stack)",
      scenario: "hot",
      appId: "elysia-prod-warm",
      color: "#ec4899",
    },
  ];

  const width = 920;
  const rowH = 34;
  const top = 86;
  const height = top + comparisons.length * rowH + 46;
  const barLeft = 248;
  const barMaxW = 360;

  const rowsSvg = comparisons
    .map((item, idx) => {
      const row = summary.rows.find(
        (r) => r.scenario === item.scenario && r.appId === item.appId,
      );
      const rps = row?.rps.median ?? 0;
      const target = row?.targetRate ?? 1;
      const p50 = row?.p50Ms.median ?? 0;
      const p95 = row?.p95Ms.median ?? 0;
      const cpu = row?.cpuPct.median ?? 0;
      const barW = Math.max(4, round2(barMaxW * Math.min(1, rps / target)));
      const y = top + idx * rowH;

      return `
  <text x="24" y="${y + 15}" font-size="12.5" font-weight="600" fill="#1e293b">${escapeXml(item.title)}</text>
  <rect x="${barLeft}" y="${y}" width="${barMaxW}" height="20" rx="5" fill="#e2e8f0" />
  <rect x="${barLeft}" y="${y}" width="${barW}" height="20" rx="5" fill="${item.color}" />
  <text x="${barLeft + barMaxW + 12}" y="${y + 15}" font-size="12" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" fill="#0f172a">${rps.toFixed(1)}/${target} RPS · p50 ${escapeXml(formatMs(p50))} · p95 ${escapeXml(formatMs(p95))} · ${cpu.toFixed(0)}% CPU</text>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Track B Production Machinery Overhead">
  <rect width="${width}" height="${height}" rx="12" fill="#f8fafc" />
  <text x="24" y="34" font-size="19" font-weight="700" fill="#0f172a">Track B Benchmark: Cost of Production Machinery (Elysia Raw vs Production)</text>
  <text x="24" y="56" font-size="12.5" fill="#475569">Production includes JWT auth, Redis rate limiting, idempotency, Redis product cache, Pino logs (info), and Prometheus /metrics</text>
  <line x1="24" y1="70" x2="${width - 24}" y2="70" stroke="#e2e8f0" />
  ${rowsSvg}
  <text x="24" y="${height - 14}" font-size="11.5" fill="#64748b">Co-located Docker run (${escapeXml(summary.commitSha.slice(0, 7))}) · Track B compares Elysia Raw exclusively against apps/api-elysia.</text>
</svg>
`;
}

export function renderSummaryMarkdown(summary: BenchmarkSummaryReport): string {
  const ramGb = (summary.hardware.totalMemoryBytes / 1024 ** 3).toFixed(1);

  const renderScenarioTable = (
    scenario: "read" | "write" | "hot" | "health",
    heading: string,
    includeTrackB = true,
  ): string => {
    const rows = summary.rows.filter(
      (r) => r.scenario === scenario && (includeTrackB || r.track === "A"),
    );
    if (rows.length === 0) {
      return "";
    }
    const header = [
      `### ${heading}`,
      "",
      "| App | Track | RPS median (min–max) | p50 | p95 | p99 | Error % | CPU % | Peak RAM | Image MB | Cold Start | LoC |",
      "| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ];
    const body = rows.map(
      (r) =>
        `| \`${r.appId}\` | ${r.track} | ${r.rps.median.toFixed(2)} (${r.rps.min.toFixed(2)}–${r.rps.max.toFixed(2)}) | ${formatMs(r.p50Ms.median)} | ${formatMs(r.p95Ms.median)} | ${formatMs(r.p99Ms.median)} | ${r.errorRatePct.median.toFixed(2)}% | ${r.cpuPct.median.toFixed(1)}% | ${r.peakMemMb.toFixed(1)} MB | ${r.imageSizeMb.toFixed(1)} MB | ${r.coldStartMedianMs.toFixed(0)} ms | ${r.locLines.toLocaleString("en-US")} |`,
    );
    return [...header, ...body, ""].join("\n");
  };

  return `# Benchmark Summary — ${summary.generatedAt.slice(0, 10)} (${summary.commitSha.slice(0, 7)})

- **Topology:** \`${summary.topology}\` (${summary.hardware.cpuCount} vCPU \`${summary.hardware.cpuModel}\`, ${ramGb} GiB RAM, ${summary.hardware.dockerVersion})
- **Container Limits:** App \`${summary.hardware.containerLimits.app.cpus} CPU / ${summary.hardware.containerLimits.app.mem}\`, MySQL 8.4 \`${summary.hardware.containerLimits.mysql.cpus} CPU / ${summary.hardware.containerLimits.mysql.mem}\` (\`innodb_buffer_pool_size=${summary.hardware.containerLimits.mysql.bufferPoolSize}\`, \`max_connections=${summary.hardware.containerLimits.mysql.maxConnections}\`), Redis \`${summary.hardware.containerLimits.redis.cpus} CPU / ${summary.hardware.containerLimits.redis.mem}\`, k6 \`${summary.hardware.containerLimits.k6.cpus} CPU\`
- **Protocol:** \`${summary.protocol.runs} × ${summary.protocol.duration}\` measured runs per scenario, \`${summary.protocol.warmupDuration}\` warmup (excluded), \`${summary.protocol.cooldownSec}s\` cooldown, shuffled app order per scenario (seed \`${summary.protocol.seed}\`)
- **Calibrated Rates:** Health \`${summary.protocol.healthRate} req/s\`, Read \`${summary.protocol.readRate} req/s\`, Write / Hot \`${summary.protocol.writeRate} req/s\`

${renderScenarioTable("read", `Product List Read (${summary.protocol.readRate} req/s)`)}
${renderScenarioTable("write", `Distributed Order Checkout (${summary.protocol.writeRate} req/s)`)}
${renderScenarioTable("hot", `Hot-Row Contention Order Checkout (${summary.protocol.writeRate} req/s, product_id=1)`)}
${renderScenarioTable("health", `Framework /health Baseline (${summary.protocol.healthRate} req/s)`)}
`;
}
