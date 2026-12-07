import { describe, expect, it } from "bun:test";
import net from "node:net";
import { resolve } from "node:path";
import { loadIntegrationConfig } from "./helpers/env";

const API_DIR = resolve(import.meta.dir, "../..");

async function reserveFreePort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((resolveListen, reject) => {
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => resolveListen());
  });
  const addr = srv.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Expected numeric ephemeral port");
  }
  const port = addr.port;
  await new Promise<void>((resolveClose) => srv.close(() => resolveClose()));
  return port;
}

function buildSubprocessEnv(
  overrides: Record<string, string>,
): Record<string, string> {
  const cfg = loadIntegrationConfig();
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    NODE_ENV: "test",
    PORT: String(cfg.port),
    APP_URL: cfg.appUrl,
    API_URL: cfg.apiUrl,
    ALLOWED_ORIGINS: cfg.allowedOrigins.join(","),
    COOKIE_SECURE: "false",
    DATABASE_URL: cfg.database.url,
    REDIS_URL: cfg.redis.url,
    REDIS_PASSWORD: cfg.redis.password,
    S3_ENDPOINT: cfg.s3.endpoint,
    S3_PUBLIC_ENDPOINT: cfg.s3.publicEndpoint,
    S3_PUBLIC_URL: cfg.s3.publicUrl,
    S3_REGION: cfg.s3.region,
    S3_BUCKET: cfg.s3.bucket,
    S3_ACCESS_KEY: cfg.s3.accessKey,
    S3_SECRET_KEY: cfg.s3.secretKey,
    S3_FORCE_PATH_STYLE: String(cfg.s3.forcePathStyle),
    JWT_ACCESS_SECRET: cfg.auth.jwtAccessSecret,
    JWT_REFRESH_SECRET: cfg.auth.jwtRefreshSecret,
    JWT_ACCESS_TTL: cfg.auth.jwtAccessTtl,
    JWT_REFRESH_TTL: cfg.auth.jwtRefreshTtl,
    PAYMENT_PROVIDER: cfg.payments.provider,
    STRIPE_SECRET_KEY: cfg.payments.stripeSecretKey,
    STRIPE_WEBHOOK_SECRET: cfg.payments.stripeWebhookSecret,
    ADMIN_EMAIL: cfg.admin.email,
    ADMIN_PASSWORD: cfg.admin.password,
    SMTP_HOST: cfg.email.smtpHost,
    SMTP_PORT: String(cfg.email.smtpPort),
    EMAIL_FROM: cfg.email.from,
    RATE_LIMIT_ENABLED: "false",
    METRICS_ENABLED: "true",
    LOG_LEVEL: "info",
    ...overrides,
  };
}

describe("Integration: Subprocess graceful SIGTERM shutdown", () => {
  it("exits API server subprocess cleanly with code 0 on SIGTERM", async () => {
    const port = await reserveFreePort();
    const proc = Bun.spawn(["bun", "run", "src/index.ts"], {
      cwd: API_DIR,
      env: buildSubprocessEnv({
        PORT: String(port),
        APP_URL: `http://127.0.0.1:${port}`,
        API_URL: `http://127.0.0.1:${port}`,
        QUEUE_PREFIX: `sigapi-${crypto.randomUUID().slice(0, 8)}`,
      }),
      stdout: "pipe",
      stderr: "pipe",
    });

    try {
      const deadline = Date.now() + 10_000;
      let ready = false;
      while (Date.now() < deadline) {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/health`);
          if (res.status === 200) {
            ready = true;
            break;
          }
        } catch {
          // Wait until server binds port
        }
        await new Promise((r) => setTimeout(r, 50));
      }

      expect(ready).toBe(true);

      proc.kill("SIGTERM");
      const exitCode = await Promise.race([
        proc.exited,
        new Promise<number>((_resolve, reject) =>
          setTimeout(
            () => reject(new Error("API subprocess did not exit in time")),
            8_000,
          ),
        ),
      ]);

      const stdout = await new Response(proc.stdout).text();
      expect(exitCode).toBe(0);
      expect(stdout).toContain("Graceful shutdown completed");
    } finally {
      if (proc.exitCode === null) {
        proc.kill("SIGKILL");
      }
    }
  });

  it("exits worker subprocess cleanly with code 0 on SIGTERM", async () => {
    const proc = Bun.spawn(["bun", "run", "src/worker.ts"], {
      cwd: API_DIR,
      env: buildSubprocessEnv({
        QUEUE_PREFIX: `sigwk-${crypto.randomUUID().slice(0, 8)}`,
      }),
      stdout: "pipe",
      stderr: "pipe",
    });

    const stdoutChunks: string[] = [];
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();

    const readLoop = (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        stdoutChunks.push(decoder.decode(value, { stream: true }));
      }
    })();

    try {
      const deadline = Date.now() + 10_000;
      let started = false;
      while (Date.now() < deadline) {
        if (stdoutChunks.join("").includes("Worker runtime started")) {
          started = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }

      expect(started).toBe(true);

      proc.kill("SIGTERM");
      const exitCode = await Promise.race([
        proc.exited,
        new Promise<number>((_resolve, reject) =>
          setTimeout(
            () => reject(new Error("Worker subprocess did not exit in time")),
            8_000,
          ),
        ),
      ]);

      await readLoop;
      const stdout = stdoutChunks.join("");
      expect(exitCode).toBe(0);
      expect(stdout).toContain("Graceful shutdown completed");
    } finally {
      if (proc.exitCode === null) {
        proc.kill("SIGKILL");
      }
    }
  });
});
