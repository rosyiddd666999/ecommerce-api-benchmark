import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { runLiveHttpContractSuite } from "../shared/contract-runner";

const COMPOSE_FILE = "docker-compose.bench.yml";
const BENCH_PORT = process.env.BENCH_API_PORT ?? "3100";
const MYSQL_PORT = process.env.MYSQL_PORT ?? "3306";
const REDIS_PORT = process.env.REDIS_PORT ?? "6380";
const MYSQL_BUFFER_POOL_SIZE = process.env.MYSQL_BUFFER_POOL_SIZE ?? "512M";
const BASE_URL = `http://127.0.0.1:${BENCH_PORT}`;
const DB_URL = `mysql://app:app@127.0.0.1:${MYSQL_PORT}/ecommerce`;
const REDIS_URL = `redis://127.0.0.1:${REDIS_PORT}`;

const BENCH_ENV: Record<string, string> = {
  ...process.env,
  MYSQL_PORT,
  REDIS_PORT,
  BENCH_API_PORT: BENCH_PORT,
  MYSQL_BUFFER_POOL_SIZE,
};

function runCmd(args: string[], extraEnv: Record<string, string> = {}): string {
  const proc = Bun.spawnSync(args, {
    env: { ...BENCH_ENV, ...extraEnv },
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
  return stdout;
}

async function waitForHealth(url: string, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) {
        return;
      }
    } catch {
      // Retry until ready.
    }
    await Bun.sleep(500);
  }
  throw new Error(`Timed out waiting for ${url}/health`);
}

async function verifyTrackATarget(
  profile: string,
  service: string,
): Promise<void> {
  console.log(`\n[verify-all] Starting ${service} (profile=${profile})...`);
  runCmd([
    "docker",
    "compose",
    "-f",
    COMPOSE_FILE,
    "--profile",
    profile,
    "up",
    "-d",
    "--build",
    service,
  ]);

  try {
    await waitForHealth(BASE_URL);
    const result = await runLiveHttpContractSuite(BASE_URL);
    console.log(
      `[verify-all] PASS ${service}: checked=${result.checkedEndpoints.join(", ")} (orderId=${result.orderId})`,
    );
  } finally {
    runCmd([
      "docker",
      "compose",
      "-f",
      COMPOSE_FILE,
      "--profile",
      profile,
      "stop",
      service,
    ]);
    runCmd([
      "docker",
      "compose",
      "-f",
      COMPOSE_FILE,
      "--profile",
      profile,
      "rm",
      "-f",
      service,
    ]);
  }
}

async function verifyProdTarget(): Promise<void> {
  console.log("\n[verify-all] Starting api-elysia-prod (Track B)...");
  runCmd([
    "docker",
    "compose",
    "-f",
    COMPOSE_FILE,
    "--profile",
    "elysia-prod",
    "up",
    "-d",
    "--build",
    "api-elysia-prod",
  ]);

  try {
    await waitForHealth(BASE_URL);
    // Verify X-Benchmark-User header is strictly rejected in production mode.
    await runLiveHttpContractSuite(BASE_URL, {
      expectRejectBenchmarkHeader: true,
    });

    // Verify real JWT login + authenticated order checkout works cleanly.
    const loginRes = await fetch(`${BASE_URL}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "customer2@example.test",
        password: "CustomerPassword123!",
      }),
    });
    if (loginRes.status !== 200) {
      throw new Error(`Track B login failed: ${loginRes.status}`);
    }
    const loginBody = (await loginRes.json()) as {
      data?: { access_token?: string };
    };
    const token = loginBody.data?.access_token;
    if (!token) {
      throw new Error("Track B login did not return access_token");
    }

    const orderRes = await fetch(`${BASE_URL}/api/v1/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "Idempotency-Key": `verify-prod-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        items: [{ product_id: 1, quantity: 1, color: "black" }],
        shipping_address: {
          recipient: "Benchmark",
          phone: "0800000000",
          street: "Jl. Benchmark 1",
          city: "Bandung",
          postal_code: "40123",
          country: "ID",
        },
      }),
    });
    if (orderRes.status !== 201) {
      throw new Error(
        `Track B authenticated checkout failed: ${orderRes.status} ${await orderRes.text()}`,
      );
    }
    console.log(
      "[verify-all] PASS api-elysia-prod: JWT auth + guard + checkout verified.",
    );
  } finally {
    runCmd([
      "docker",
      "compose",
      "-f",
      COMPOSE_FILE,
      "--profile",
      "elysia-prod",
      "stop",
      "api-elysia-prod",
    ]);
    runCmd([
      "docker",
      "compose",
      "-f",
      COMPOSE_FILE,
      "--profile",
      "elysia-prod",
      "rm",
      "-f",
      "api-elysia-prod",
    ]);
  }
}

async function main(): Promise<void> {
  if (!existsSync(resolve(COMPOSE_FILE))) {
    throw new Error(`${COMPOSE_FILE} not found`);
  }

  console.log("[verify-all] Booting MySQL & Redis benchmark dependencies...");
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
    DATABASE_URL: DB_URL,
    REDIS_URL,
    JWT_ACCESS_SECRET: "verify-bench-jwt-access-secret-key-0123",
    JWT_REFRESH_SECRET: "verify-bench-jwt-refresh-secret-key-0123",
    S3_ENDPOINT: "http://127.0.0.1:9000",
    S3_BUCKET: "ecommerce",
    S3_ACCESS_KEY: "minioadmin",
    S3_SECRET_KEY: "minioadmin",
    PAYMENT_PROVIDER: "mock",
  };

  console.log(
    "[verify-all] Running migrations and deterministic benchmark seed...",
  );
  runCmd(["bun", "run", "db:migrate"], dbEnv);
  runCmd(["bun", "run", "db:seed:bench"], dbEnv);
  runCmd(["./benchmarks/seed/reset.sh"], { MYSQL_PORT, REDIS_PORT });

  const targets = [
    { profile: "elysia-raw", service: "api-elysia-raw" },
    { profile: "fastapi", service: "api-fastapi" },
    { profile: "rust-axum", service: "api-rust-axum" },
  ];

  for (const target of targets) {
    runCmd(["./benchmarks/seed/reset.sh"], { MYSQL_PORT, REDIS_PORT });
    await verifyTrackATarget(target.profile, target.service);
  }

  runCmd(["./benchmarks/seed/reset.sh"], { MYSQL_PORT, REDIS_PORT });
  await verifyProdTarget();

  runCmd(["./benchmarks/seed/reset.sh"], { MYSQL_PORT, REDIS_PORT });
  console.log(
    "\n[verify-all] ALL 4 comparators passed live MySQL 8.4 contract parity!",
  );
}

await main();
