import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { analyzeK6RampNdjson, type CalibrationResult } from "./calibrate-lib";

const COMPOSE_FILE = "docker-compose.bench.yml";
const BENCH_PORT = process.env.BENCH_API_PORT ?? "3100";
const MYSQL_PORT = process.env.MYSQL_PORT ?? "3306";
const REDIS_PORT = process.env.REDIS_PORT ?? "6380";
const MYSQL_BUFFER_POOL_SIZE = process.env.MYSQL_BUFFER_POOL_SIZE ?? "512M";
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

async function waitForHealth(timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_HOST_URL}/health`);
      if (res.ok) {
        return;
      }
    } catch {
      // Poll until healthy.
    }
    await Bun.sleep(150);
  }
  throw new Error(`Timed out waiting for ${BASE_HOST_URL}/health`);
}

function getComposeNetworkName(): string {
  const mysqlCid = runCmd([
    "docker",
    "compose",
    "-f",
    COMPOSE_FILE,
    "ps",
    "-q",
    "mysql",
  ]);
  return runCmd([
    "docker",
    "inspect",
    mysqlCid,
    "--format",
    "{{range $k, $_ := .NetworkSettings.Networks}}{{$k}}{{end}}",
  ]);
}

function runRampCalibration(params: {
  network: string;
  target: "read" | "write" | "health";
  startRate: number;
  maxRate: number;
  steps: number;
  stageSeconds: number;
  capFixedRate?: number;
}): CalibrationResult {
  const tmpFileName = `calibration-${params.target}-${Date.now()}.ndjson`;
  const tmpHostPath = resolve("benchmarks", tmpFileName);
  try {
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
      "BASE_URL=http://api-elysia-raw:3000/api/v1",
      "-e",
      `TARGET=${params.target}`,
      "-e",
      `START_RATE=${params.startRate}`,
      "-e",
      `MAX_RATE=${params.maxRate}`,
      "-e",
      `STEPS=${params.steps}`,
      "-e",
      `STAGE_SECONDS=${params.stageSeconds}`,
      "grafana/k6:0.54.0",
      "run",
      "--out",
      `json=${tmpFileName}`,
      "k6/ramp.js",
    );
    console.log(
      `[calibrate] Running ramp target=${params.target} (${params.startRate}->${params.maxRate} req/s, ${params.steps}x${params.stageSeconds}s)...`,
    );
    runCmd(args);
    const ndjson = readFileSync(tmpHostPath, "utf-8");
    return analyzeK6RampNdjson({
      ndjson,
      target: params.target,
      startRate: params.startRate,
      maxRate: params.maxRate,
      steps: params.steps,
      stageSeconds: params.stageSeconds,
      capFixedRate: params.capFixedRate,
    });
  } finally {
    rmSync(tmpHostPath, { force: true });
  }
}

async function main(): Promise<void> {
  const outPath =
    process.argv[2] ?? "benchmarks/results/calibration-latest.json";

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
    JWT_ACCESS_SECRET: "bench-calib-jwt-access-secret-key-0123",
    JWT_REFRESH_SECRET: "bench-calib-jwt-refresh-secret-key-0123",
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

  runCmd([
    "docker",
    "compose",
    "-f",
    COMPOSE_FILE,
    "--profile",
    "elysia-raw",
    "up",
    "-d",
    "--build",
    "api-elysia-raw",
  ]);

  try {
    await waitForHealth();

    // Warmup before calibration
    runCmd([
      "docker",
      "run",
      "--rm",
      "--cpus",
      "1.0",
      "--network",
      network,
      "-v",
      `${resolve("benchmarks")}:/benchmarks`,
      "-w",
      "/benchmarks",
      "-e",
      "BASE_URL=http://api-elysia-raw:3000/api/v1",
      "-e",
      "RATE=100",
      "-e",
      "DURATION=15s",
      "grafana/k6:0.54.0",
      "run",
      "k6/read.js",
    ]);

    const readCal = runRampCalibration({
      network,
      target: "read",
      startRate: 50,
      maxRate: 1500,
      steps: 10,
      stageSeconds: 12,
    });

    runCmd(["./benchmarks/seed/reset.sh"], { MYSQL_PORT, REDIS_PORT });

    const writeCal = runRampCalibration({
      network,
      target: "write",
      startRate: 25,
      maxRate: 400,
      steps: 8,
      stageSeconds: 12,
      capFixedRate: 200,
    });

    runCmd(["./benchmarks/seed/reset.sh"], { MYSQL_PORT, REDIS_PORT });

    const healthCal = runRampCalibration({
      network,
      target: "health",
      startRate: 200,
      maxRate: 3000,
      steps: 8,
      stageSeconds: 10,
    });

    const summary = {
      generatedAt: new Date().toISOString(),
      mysqlBufferPoolSize: MYSQL_BUFFER_POOL_SIZE,
      topology: "co-located",
      read: readCal,
      write: writeCal,
      health: healthCal,
      recommendedRates: {
        healthRate: healthCal.recommendedFixedRate,
        readRate: readCal.recommendedFixedRate,
        writeRate: writeCal.recommendedFixedRate,
      },
    };

    const absOut = resolve(outPath);
    mkdirSync(resolve(absOut, ".."), { recursive: true });
    writeFileSync(absOut, `${JSON.stringify(summary, null, 2)}\n`);
    console.log("\n[calibrate] Calibration complete:");
    console.log(JSON.stringify(summary.recommendedRates, null, 2));
  } finally {
    runCmd([
      "docker",
      "compose",
      "-f",
      COMPOSE_FILE,
      "--profile",
      "elysia-raw",
      "stop",
      "api-elysia-raw",
    ]);
    runCmd([
      "docker",
      "compose",
      "-f",
      COMPOSE_FILE,
      "--profile",
      "elysia-raw",
      "rm",
      "-f",
      "api-elysia-raw",
    ]);
  }
}

await main();
