import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, hostname, totalmem } from "node:os";
import { resolve } from "node:path";
import {
  countSourceLoc,
  type DockerStatsSample,
  type K6RunMetrics,
  parseDockerStatsLine,
  parseK6SummaryJson,
  parseRedisInfoStats,
  round2,
  shuffleWithSeed,
  summarizeSeries,
} from "./lib";

type TrackMode = "a" | "b" | "all";
type ScenarioName = "health" | "read" | "write" | "hot";

interface AppSpec {
  id: string;
  track: "A" | "B";
  profile: string;
  service: string;
  dockerfile: string;
  locDir: string;
  cacheMode?: "warm" | "cold";
}

const APP_SPECS: Record<string, AppSpec> = {
  "elysia-raw": {
    id: "elysia-raw",
    track: "A",
    profile: "elysia-raw",
    service: "api-elysia-raw",
    dockerfile: "benchmarks/api-elysia-raw/Dockerfile",
    locDir: "benchmarks/api-elysia-raw/src",
  },
  fastapi: {
    id: "fastapi",
    track: "A",
    profile: "fastapi",
    service: "api-fastapi",
    dockerfile: "benchmarks/api-fastapi/Dockerfile",
    locDir: "benchmarks/api-fastapi/app",
  },
  "rust-axum": {
    id: "rust-axum",
    track: "A",
    profile: "rust-axum",
    service: "api-rust-axum",
    dockerfile: "benchmarks/api-rust-axum/Dockerfile",
    locDir: "benchmarks/api-rust-axum/src",
  },
  "elysia-prod-warm": {
    id: "elysia-prod-warm",
    track: "B",
    profile: "elysia-prod",
    service: "api-elysia-prod",
    dockerfile: "apps/api-elysia/Dockerfile",
    locDir: "apps/api-elysia/src",
    cacheMode: "warm",
  },
  "elysia-prod-cold": {
    id: "elysia-prod-cold",
    track: "B",
    profile: "elysia-prod",
    service: "api-elysia-prod",
    dockerfile: "apps/api-elysia/Dockerfile",
    locDir: "apps/api-elysia/src",
    cacheMode: "cold",
  },
};

interface CliOptions {
  track: TrackMode;
  apps: string[];
  scenarios: ScenarioName[];
  runs: number;
  duration: string;
  warmupDuration: string;
  cooldownSec: number;
  readRate: number;
  writeRate: number;
  healthRate: number;
  seed: number;
  outDir: string;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    track: "all",
    apps: [],
    scenarios: ["health", "read", "write", "hot"],
    runs: 3,
    duration: "120s",
    warmupDuration: "30s",
    cooldownSec: 120,
    readRate: 300,
    writeRate: 100,
    healthRate: 1000,
    seed: Date.now() & 0xffff_ffff,
    outDir: `benchmarks/results/${new Date().toISOString().replaceAll(":", "-").slice(0, 19)}Z`,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    const next = argv[i + 1];
    if (arg === "--track" && next) {
      opts.track = next.toLowerCase() as TrackMode;
      i += 1;
    } else if (arg === "--apps" && next) {
      opts.apps = next
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      i += 1;
    } else if (arg === "--scenarios" && next) {
      opts.scenarios = next.split(",").map((s) => s.trim()) as ScenarioName[];
      i += 1;
    } else if (arg === "--runs" && next) {
      opts.runs = Math.max(1, Number(next));
      i += 1;
    } else if (arg === "--duration" && next) {
      opts.duration = next;
      i += 1;
    } else if (arg === "--warmup" && next) {
      opts.warmupDuration = next;
      i += 1;
    } else if (arg === "--cooldown" && next) {
      opts.cooldownSec = Math.max(0, Number(next));
      i += 1;
    } else if (arg === "--read-rate" && next) {
      opts.readRate = Math.max(1, Number(next));
      i += 1;
    } else if (arg === "--write-rate" && next) {
      opts.writeRate = Math.max(1, Math.min(200, Number(next)));
      i += 1;
    } else if (arg === "--health-rate" && next) {
      opts.healthRate = Math.max(1, Number(next));
      i += 1;
    } else if (arg === "--seed" && next) {
      opts.seed = Number(next);
      i += 1;
    } else if (arg === "--out" && next) {
      opts.outDir = next;
      i += 1;
    }
  }

  if (opts.apps.length === 0) {
    if (opts.track === "a") {
      opts.apps = ["elysia-raw", "fastapi", "rust-axum"];
    } else if (opts.track === "b") {
      opts.apps = ["elysia-raw", "elysia-prod-warm", "elysia-prod-cold"];
    } else {
      opts.apps = [
        "elysia-raw",
        "fastapi",
        "rust-axum",
        "elysia-prod-warm",
        "elysia-prod-cold",
      ];
    }
  }

  return opts;
}

const COMPOSE_FILE = "docker-compose.bench.yml";
const BENCH_PORT = process.env.BENCH_API_PORT ?? "3100";
const MYSQL_PORT = process.env.MYSQL_PORT ?? "3306";
const REDIS_PORT = process.env.REDIS_PORT ?? "6380";
const MYSQL_BUFFER_POOL_SIZE = process.env.MYSQL_BUFFER_POOL_SIZE ?? "1G";
const BASE_HOST_URL = `http://127.0.0.1:${BENCH_PORT}`;
const COMPOSE_ENV: Record<string, string> = {
  ...process.env,
  MYSQL_PORT,
  REDIS_PORT,
  BENCH_API_PORT: BENCH_PORT,
  MYSQL_BUFFER_POOL_SIZE,
};

function runCmd(args: string[], extraEnv: Record<string, string> = {}): string {
  const proc = Bun.spawnSync(args, {
    env: { ...COMPOSE_ENV, ...extraEnv },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = proc.stdout.toString();
  const stderr = proc.stderr.toString();
  if (proc.exitCode !== 0) {
    throw new Error(
      `Command failed (${args.join(" ")}):\n${stdout}\n${stderr}`,
    );
  }
  return stdout.trim();
}

async function waitForHealth(timeoutMs = 45_000): Promise<number> {
  const start = performance.now();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_HOST_URL}/health`);
      if (res.ok) {
        return round2(performance.now() - start);
      }
    } catch {
      // Poll until healthy.
    }
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for ${BASE_HOST_URL}/health`);
}

function getContainerId(service: string): string {
  return runCmd(["docker", "compose", "-f", COMPOSE_FILE, "ps", "-q", service]);
}

function sampleDockerStats(containerId: string): DockerStatsSample | null {
  const out = runCmd([
    "docker",
    "stats",
    "--no-stream",
    "--format",
    "{{.CPUPerc}}|{{.MemUsage}}",
    containerId,
  ]);
  return parseDockerStatsLine(out);
}

function getMysqlThreadsConnected(): number {
  const mysqlCid = getContainerId("mysql");
  const out = runCmd([
    "docker",
    "exec",
    mysqlCid,
    "mysql",
    "-N",
    "-s",
    "-uroot",
    `-p${process.env.MYSQL_ROOT_PASSWORD ?? "root"}`,
    "-e",
    "SHOW STATUS LIKE 'Threads_connected';",
  ]);
  const parts = out.split(/\s+/);
  return Number(parts[1] ?? 0);
}

function getRedisStats(): {
  keyspaceHits: number;
  keyspaceMisses: number;
  hitRatioPct: number;
} {
  const redisCid = getContainerId("redis");
  const info = runCmd([
    "docker",
    "exec",
    redisCid,
    "redis-cli",
    "INFO",
    "stats",
  ]);
  return parseRedisInfoStats(info);
}

function flushRedisOnly(): void {
  const redisCid = getContainerId("redis");
  runCmd(["docker", "exec", redisCid, "redis-cli", "FLUSHDB"]);
}

async function loginTrackBUser(): Promise<string> {
  const res = await fetch(`${BASE_HOST_URL}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "customer2@example.test",
      password: "CustomerPassword123!",
    }),
  });
  if (!res.ok) {
    throw new Error(`Track B login failed: ${res.status} ${await res.text()}`);
  }
  const json = (await res.json()) as { data?: { access_token?: string } };
  const token = json.data?.access_token;
  if (!token) {
    throw new Error("Track B login response missing access_token");
  }
  return token;
}

function getComposeNetworkName(): string {
  const mysqlCid = getContainerId("mysql");
  return runCmd([
    "docker",
    "inspect",
    mysqlCid,
    "--format",
    "{{range $k, $_ := .NetworkSettings.Networks}}{{$k}}{{end}}",
  ]);
}

function runK6InDocker(params: {
  network: string;
  script: string;
  targetBaseUrl: string;
  rate: number;
  duration: string;
  summaryExportRelPath?: string;
  extraEnv?: Record<string, string>;
}): string {
  const args = [
    "docker",
    "run",
    "--rm",
    "--cpus",
    "1.0",
    "--network",
    params.network,
    "-v",
    `${resolve("benchmarks")}:/benchmarks`,
    "-w",
    "/benchmarks",
  ];

  if (
    typeof process.getuid === "function" &&
    typeof process.getgid === "function"
  ) {
    args.push("--user", `${process.getuid()}:${process.getgid()}`);
  }

  args.push(
    "-e",
    `BASE_URL=${params.targetBaseUrl}`,
    "-e",
    `RATE=${params.rate}`,
    "-e",
    `DURATION=${params.duration}`,
  );
  if (params.extraEnv) {
    for (const [k, v] of Object.entries(params.extraEnv)) {
      args.push("-e", `${k}=${v}`);
    }
  }

  args.push("grafana/k6:0.54.0", "run");
  if (params.summaryExportRelPath) {
    args.push("--summary-export", params.summaryExportRelPath);
  }
  args.push(params.script);

  return runCmd(args);
}

async function runK6WithStats(params: {
  containerId: string;
  network: string;
  script: string;
  targetBaseUrl: string;
  rate: number;
  duration: string;
  summaryExportAbsPath: string;
  summaryExportRelPath: string;
  extraEnv?: Record<string, string>;
}): Promise<{
  metrics: K6RunMetrics;
  samples: DockerStatsSample[];
  mysqlThreads: number;
}> {
  const args = [
    "docker",
    "run",
    "--rm",
    "--cpus",
    "1.0",
    "--network",
    params.network,
    "-v",
    `${resolve("benchmarks")}:/benchmarks`,
    "-w",
    "/benchmarks",
  ];
  if (
    typeof process.getuid === "function" &&
    typeof process.getgid === "function"
  ) {
    args.push("--user", `${process.getuid()}:${process.getgid()}`);
  }
  args.push(
    "-e",
    `BASE_URL=${params.targetBaseUrl}`,
    "-e",
    `RATE=${params.rate}`,
    "-e",
    `DURATION=${params.duration}`,
  );
  if (params.extraEnv) {
    for (const [k, v] of Object.entries(params.extraEnv)) {
      args.push("-e", `${k}=${v}`);
    }
  }
  args.push(
    "grafana/k6:0.54.0",
    "run",
    "--summary-export",
    params.summaryExportRelPath,
    params.script,
  );

  const proc = Bun.spawn(args, {
    env: COMPOSE_ENV,
    stdout: "pipe",
    stderr: "pipe",
  });

  const samples: DockerStatsSample[] = [];
  let running = true;
  const pollLoop = (async () => {
    while (running) {
      await Bun.sleep(5000);
      if (!running) {
        break;
      }
      try {
        const sample = sampleDockerStats(params.containerId);
        if (sample) {
          samples.push(sample);
        }
      } catch {
        // Ignore transient docker stats read error.
      }
    }
  })();

  const exitCode = await proc.exited;
  running = false;
  await pollLoop;

  const mysqlThreads = getMysqlThreadsConnected();
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();

  if (exitCode !== 0 && !existsSummary(params.summaryExportAbsPath)) {
    throw new Error(`k6 failed (exit ${exitCode}):\n${stdout}\n${stderr}`);
  }

  const rawJson = await Bun.file(params.summaryExportAbsPath).json();
  return {
    metrics: parseK6SummaryJson(rawJson),
    samples,
    mysqlThreads,
  };
}

function existsSummary(path: string): boolean {
  try {
    return Bun.file(path).size > 0;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const outAbs = resolve(opts.outDir);
  mkdirSync(outAbs, { recursive: true });
  const resultsRoot = resolve("benchmarks");
  const outRelFromBenchmarks = outAbs.startsWith(`${resultsRoot}/`)
    ? outAbs.slice(resultsRoot.length + 1)
    : opts.outDir.replace(/^benchmarks\//, "");

  console.log(
    `[runner] Starting benchmark dependencies (pool=${MYSQL_BUFFER_POOL_SIZE})...`,
  );
  runCmd([
    "docker",
    "compose",
    "-f",
    COMPOSE_FILE,
    "up",
    "-d",
    "--wait",
    "mysql",
    "redis",
  ]);

  const dbEnv = {
    DATABASE_URL: `mysql://app:app@127.0.0.1:${MYSQL_PORT}/ecommerce`,
    REDIS_URL: `redis://127.0.0.1:${REDIS_PORT}`,
    JWT_ACCESS_SECRET: "bench-seed-jwt-access-secret-key-0123",
    JWT_REFRESH_SECRET: "bench-seed-jwt-refresh-secret-key-0123",
    S3_ENDPOINT: "http://127.0.0.1:9000",
    S3_BUCKET: "ecommerce",
    S3_ACCESS_KEY: "minioadmin",
    S3_SECRET_KEY: "minioadmin",
    PAYMENT_PROVIDER: "mock",
  };
  runCmd(["bun", "run", "db:migrate"], dbEnv);
  runCmd(["bun", "run", "db:seed:bench"], dbEnv);
  runCmd(["./benchmarks/seed/reset.sh"], { MYSQL_PORT, REDIS_PORT });

  const network = getComposeNetworkName();

  // Build selected images upfront so build times & image sizes are recorded fairly.
  const builtProfiles = new Set<string>();
  const appBuilds: Record<
    string,
    {
      buildTimeMs: number;
      imageSizeBytes: number;
      imageSizeMb: number;
      loc: { files: number; nonEmptyLines: number };
      coldStartMs: number[];
    }
  > = {};

  for (const appId of opts.apps) {
    const spec = APP_SPECS[appId];
    if (!spec) {
      throw new Error(`Unknown app id: ${appId}`);
    }
    if (!builtProfiles.has(spec.profile)) {
      console.log(`[runner] Building image for ${spec.service}...`);
      const t0 = performance.now();
      runCmd([
        "docker",
        "compose",
        "-f",
        COMPOSE_FILE,
        "--profile",
        spec.profile,
        "build",
        spec.service,
      ]);
      const buildTimeMs = round2(performance.now() - t0);
      const imageName = `ecommerce-bench-${spec.service}`;
      const sizeStr = runCmd([
        "docker",
        "image",
        "inspect",
        imageName,
        "--format",
        "{{.Size}}",
      ]);
      const imageSizeBytes = Number(sizeStr);
      appBuilds[appId] = {
        buildTimeMs,
        imageSizeBytes,
        imageSizeMb: round2(imageSizeBytes / (1024 * 1024)),
        loc: countSourceLoc(resolve(spec.locDir)),
        coldStartMs: [],
      };
      builtProfiles.add(spec.profile);
    } else {
      const existingBuild = Object.values(appBuilds).find(Boolean);
      appBuilds[appId] = {
        buildTimeMs: existingBuild?.buildTimeMs ?? 0,
        imageSizeBytes: existingBuild?.imageSizeBytes ?? 0,
        imageSizeMb: existingBuild?.imageSizeMb ?? 0,
        loc: countSourceLoc(resolve(spec.locDir)),
        coldStartMs: [],
      };
    }
  }

  const dockerStatsLogLines: string[] = [];
  const scenarioOrder: Record<string, string[]> = {};
  const runRecords: Array<Record<string, unknown>> = [];

  for (const scenario of opts.scenarios) {
    // Never run elysia-prod-cold for write-only or health scenarios (cold cache applies to read).
    const eligibleApps = opts.apps.filter((id) => {
      if (id === "elysia-prod-cold" && scenario !== "read") {
        return false;
      }
      return true;
    });
    const orderedApps = shuffleWithSeed(
      eligibleApps,
      opts.seed + scenario.length,
    );
    scenarioOrder[scenario] = orderedApps;

    console.log(
      `\n=== Scenario '${scenario}' order: ${orderedApps.join(" -> ")} ===`,
    );

    for (const appId of orderedApps) {
      const spec = APP_SPECS[appId] as AppSpec;
      const isWrite = scenario === "write" || scenario === "hot";
      const rate =
        scenario === "health"
          ? opts.healthRate
          : scenario === "read"
            ? opts.readRate
            : opts.writeRate;
      const warmupRate = Math.max(1, Math.floor(rate / 2));
      const script =
        scenario === "health"
          ? "k6/health.js"
          : scenario === "read"
            ? "k6/read.js"
            : "k6/write.js";

      if (isWrite) {
        runCmd(["./benchmarks/seed/reset.sh"], { MYSQL_PORT, REDIS_PORT });
      } else if (spec.cacheMode === "cold" || spec.cacheMode === "warm") {
        flushRedisOnly();
      }

      console.log(
        `[runner] Starting ${spec.service} for ${appId}/${scenario}...`,
      );
      const bootT0 = performance.now();
      runCmd([
        "docker",
        "compose",
        "-f",
        COMPOSE_FILE,
        "--profile",
        spec.profile,
        "up",
        "-d",
        "--no-build",
        spec.service,
      ]);

      try {
        await waitForHealth();
        const coldMs = round2(performance.now() - bootT0);
        appBuilds[appId]?.coldStartMs.push(coldMs);
        const containerId = getContainerId(spec.service);
        const targetBaseUrl = `http://${spec.service}:3000/api/v1`;

        const k6ExtraEnv: Record<string, string> = {};
        if (scenario === "hot") {
          k6ExtraEnv.WRITE_MODE = "hot";
        }
        if (spec.track === "B") {
          k6ExtraEnv.AUTH_TOKEN = await loginTrackBUser();
        }

        // Warmup
        if (spec.cacheMode !== "cold") {
          console.log(
            `[runner] Warmup ${appId}/${scenario} at ${warmupRate} req/s for ${opts.warmupDuration}...`,
          );
          runK6InDocker({
            network,
            script,
            targetBaseUrl,
            rate: warmupRate,
            duration: opts.warmupDuration,
            extraEnv: k6ExtraEnv,
          });
        } else {
          // Warmup only DB/app runtime then flush Redis so cache starts cold before measured reads.
          console.log(
            `[runner] Warming app & DB then flushing Redis for cold-cache read...`,
          );
          await fetch(`${BASE_HOST_URL}/health`);
          flushRedisOnly();
        }

        const runRps: number[] = [];
        const runP95: number[] = [];
        const runP99: number[] = [];
        const runErr: number[] = [];

        for (let runIdx = 1; runIdx <= opts.runs; runIdx += 1) {
          if (isWrite) {
            runCmd(["./benchmarks/seed/reset.sh"], { MYSQL_PORT, REDIS_PORT });
          } else if (spec.cacheMode === "cold") {
            flushRedisOnly();
          }

          if (spec.cacheMode === "warm" && scenario === "read") {
            await fetch(
              `${BASE_HOST_URL}/api/v1/products?category_id=1&page=1&limit=20&sort=id`,
            );
          }

          const relSummary = `${outRelFromBenchmarks}/${appId}-${scenario}-run${runIdx}.json`;
          const absSummary = `${outAbs}/${appId}-${scenario}-run${runIdx}.json`;
          console.log(
            `[runner] Measured run ${runIdx}/${opts.runs}: ${appId}/${scenario} @ ${rate} req/s (${opts.duration})`,
          );

          const measured = await runK6WithStats({
            containerId,
            network,
            script,
            targetBaseUrl,
            rate,
            duration: opts.duration,
            summaryExportAbsPath: absSummary,
            summaryExportRelPath: relSummary,
            extraEnv: k6ExtraEnv,
          });

          runRps.push(measured.metrics.rps);
          runP95.push(measured.metrics.p95Ms);
          runP99.push(measured.metrics.p99Ms);
          runErr.push(measured.metrics.errorRatePct);

          for (const s of measured.samples) {
            dockerStatsLogLines.push(
              `${s.timestamp} app=${appId} scenario=${scenario} run=${runIdx} cpu_pct=${s.cpuPct} mem_bytes=${s.memUsedBytes}`,
            );
          }

          const redisStats = spec.track === "B" ? getRedisStats() : null;
          const peakMemMb = round2(
            Math.max(0, ...measured.samples.map((s) => s.memUsedBytes)) /
              (1024 * 1024),
          );
          const avgCpuPct =
            measured.samples.length > 0
              ? round2(
                  measured.samples.reduce((acc, s) => acc + s.cpuPct, 0) /
                    measured.samples.length,
                )
              : 0;

          runRecords.push({
            appId,
            track: spec.track,
            scenario,
            run: runIdx,
            targetRate: rate,
            duration: opts.duration,
            coldStartMs: coldMs,
            ...measured.metrics,
            avgCpuPct,
            peakMemMb,
            mysqlThreadsConnected: measured.mysqlThreads,
            redisCacheStats: redisStats,
            summaryFile: `${appId}-${scenario}-run${runIdx}.json`,
          });

          if (runIdx < opts.runs && opts.cooldownSec > 0) {
            console.log(`[runner] Cooldown ${opts.cooldownSec}s...`);
            await Bun.sleep(opts.cooldownSec * 1000);
          }
        }

        console.log(
          `[runner] ${appId}/${scenario} median RPS=${summarizeSeries(runRps).median} p95=${summarizeSeries(runP95).median}ms p99=${summarizeSeries(runP99).median}ms err=${summarizeSeries(runErr).median}%`,
        );
      } finally {
        runCmd([
          "docker",
          "compose",
          "-f",
          COMPOSE_FILE,
          "--profile",
          spec.profile,
          "stop",
          spec.service,
        ]);
        runCmd([
          "docker",
          "compose",
          "-f",
          COMPOSE_FILE,
          "--profile",
          spec.profile,
          "rm",
          "-f",
          spec.service,
        ]);
      }
    }
  }

  const commitSha = runCmd(["git", "rev-parse", "HEAD"]);
  const dockerVersion = runCmd(["docker", "--version"]);
  const gitDirty = runCmd(["git", "status", "--porcelain"]).length > 0;

  writeFileSync(
    `${outAbs}/docker-stats.txt`,
    `${dockerStatsLogLines.join("\n")}\n`,
  );

  const meta = {
    generatedAt: new Date().toISOString(),
    commitSha,
    gitDirty,
    topology: "co-located",
    hardware: {
      hostname: hostname(),
      cpuModel: cpus()[0]?.model ?? "unknown",
      cpuCount: cpus().length,
      totalMemoryBytes: totalmem(),
      dockerVersion,
      k6Image: "grafana/k6:0.54.0",
      containerLimits: {
        app: { cpus: 2.0, mem: "1g" },
        mysql: {
          cpus: 1.5,
          mem: "2g",
          bufferPoolSize: MYSQL_BUFFER_POOL_SIZE,
          maxConnections: 100,
        },
        redis: { cpus: 0.25, mem: "256m" },
        k6: { cpus: 1.0 },
      },
    },
    protocol: {
      runs: opts.runs,
      duration: opts.duration,
      warmupDuration: opts.warmupDuration,
      cooldownSec: opts.cooldownSec,
      readRate: opts.readRate,
      writeRate: opts.writeRate,
      healthRate: opts.healthRate,
      trackBRateLimits: {
        RATE_LIMIT_ENABLED: true,
        RATE_LIMIT_AUTH_MAX: 1_000_000,
        RATE_LIMIT_PRODUCTS_MAX: 1_000_000,
        RATE_LIMIT_ORDERS_MAX: 1_000_000,
        RATE_LIMIT_API_MAX: 1_000_000,
      },
      seed: opts.seed,
      scenarioOrder,
    },
    apps: appBuilds,
    runs: runRecords,
  };

  writeFileSync(`${outAbs}/meta.json`, `${JSON.stringify(meta, null, 2)}\n`);
  console.log(
    `\n[runner] Completed benchmark suite. Artifacts written to ${opts.outDir}`,
  );
}

await main();
