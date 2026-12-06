import { describe, expect, it } from "bun:test";
import { Writable } from "node:stream";
import { createApp } from "../../src/app";
import { createLogger, sanitizeErrorForLog } from "../../src/logging/logger";

function createMemoryLogSink() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString("utf8"));
      callback();
    },
  });

  const parseEntries = () =>
    chunks
      .join("")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);

  return { stream, raw: () => chunks.join(""), parseEntries };
}

describe("X-Request-Id middleware", () => {
  it("generates X-Request-Id when absent on 200 responses and OPTIONS preflight", async () => {
    const app = createApp({ allowedOrigins: ["http://localhost:3001"] });

    const res = await app.handle(new Request("http://localhost/api/v1"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toMatch(/^req_/);

    const preflightRes = await app.handle(
      new Request("http://localhost/api/v1", {
        method: "OPTIONS",
        headers: {
          Origin: "http://localhost:3001",
          "Access-Control-Request-Method": "GET",
        },
      }),
    );
    expect(preflightRes.status).toBe(204);
    expect(preflightRes.headers.get("x-request-id")).toMatch(/^req_/);
  });

  it("echoes safe X-Request-Id and rejects unsafe or oversized values", async () => {
    const app = createApp();

    const safeRes = await app.handle(
      new Request("http://localhost/api/v1", {
        headers: { "X-Request-Id": "trace-01.safe_OK" },
      }),
    );
    expect(safeRes.headers.get("x-request-id")).toBe("trace-01.safe_OK");

    const unsafeRes = await app.handle(
      new Request("http://localhost/api/v1", {
        headers: { "X-Request-Id": "bad/value with spaces" },
      }),
    );
    expect(unsafeRes.headers.get("x-request-id")).toMatch(/^req_/);

    const oversizedRes = await app.handle(
      new Request("http://localhost/api/v1", {
        headers: { "X-Request-Id": "a".repeat(101) },
      }),
    );
    expect(oversizedRes.headers.get("x-request-id")).toMatch(/^req_/);
  });

  it("matches X-Request-Id header with error.request_id on 404 and 500 errors", async () => {
    const sink = createMemoryLogSink();
    const logger = createLogger({ level: "info", destination: sink.stream });
    const app = createApp({ logger }).get("/api/v1/_test/crash", () => {
      throw new Error(
        "mysql://app:super_secret_pw@mysql:3306/ecommerce connection lost",
      );
    });

    const notFoundRes = await app.handle(
      new Request("http://localhost/api/v1/missing", {
        headers: { "X-Request-Id": "req-missing-404" },
      }),
    );
    const notFoundJson = (await notFoundRes.json()) as {
      error: { request_id: string };
    };
    expect(notFoundRes.headers.get("x-request-id")).toBe("req-missing-404");
    expect(notFoundJson.error.request_id).toBe("req-missing-404");

    const crashRes = await app.handle(
      new Request("http://localhost/api/v1/_test/crash"),
    );
    const crashJson = (await crashRes.json()) as {
      error: { request_id: string };
    };
    expect(crashRes.status).toBe(500);
    expect(crashRes.headers.get("x-request-id")).toBe(
      crashJson.error.request_id,
    );
    expect(sink.raw()).not.toContain("super_secret_pw");
    expect(sink.raw()).toContain("mysql://[REDACTED]@mysql:3306/ecommerce");
  });
});

describe("Pino structured logging and redaction", () => {
  it("redacts sensitive credentials and headers in Pino JSON output", () => {
    const sink = createMemoryLogSink();
    const logger = createLogger({ level: "info", destination: sink.stream });

    logger.info(
      {
        authorization: "Bearer secret_jwt_value",
        cookie: "refresh_token=raw_cookie_secret",
        password: "plaintext_password_123",
        token: "top_secret_token",
        secret: "top_secret_key",
        headers: {
          authorization: "Bearer nested_secret_jwt",
          cookie: "nested_cookie_secret",
          "set-cookie": "refresh_token=nested_set_cookie",
        },
        payload: {
          password: "nested_password",
          refresh_token: "nested_refresh_token",
          secret: "nested_secret_value",
          email: "customer@example.com",
        },
      },
      "audit test",
    );

    const raw = sink.raw();
    expect(raw).not.toContain("secret_jwt_value");
    expect(raw).not.toContain("raw_cookie_secret");
    expect(raw).not.toContain("plaintext_password_123");
    expect(raw).not.toContain("top_secret_token");
    expect(raw).not.toContain("top_secret_key");
    expect(raw).not.toContain("nested_secret_jwt");
    expect(raw).not.toContain("nested_cookie_secret");
    expect(raw).not.toContain("nested_set_cookie");
    expect(raw).not.toContain("nested_password");
    expect(raw).not.toContain("nested_refresh_token");
    expect(raw).not.toContain("nested_secret_value");

    const [entry] = sink.parseEntries();
    expect(entry?.authorization).toBe("[REDACTED]");
    expect(entry?.cookie).toBe("[REDACTED]");
    expect(entry?.password).toBe("[REDACTED]");
    expect(entry?.token).toBe("[REDACTED]");
    expect(entry?.secret).toBe("[REDACTED]");
    expect((entry?.headers as Record<string, unknown>)?.authorization).toBe(
      "[REDACTED]",
    );
    expect((entry?.headers as Record<string, unknown>)?.["set-cookie"]).toBe(
      "[REDACTED]",
    );
  });

  it("logs structured request completion metadata without query strings", async () => {
    const sink = createMemoryLogSink();
    const logger = createLogger({ level: "info", destination: sink.stream });
    const app = createApp({ logger, trustProxy: true });

    const res = await app.handle(
      new Request("http://localhost/api/v1?secret_probe=ignore_me", {
        headers: {
          "X-Request-Id": "req-life-1",
          "X-Forwarded-For": "203.0.113.55",
          Authorization: "Bearer do_not_log_me",
        },
      }),
    );

    expect(res.status).toBe(200);
    // Elysia schedules onAfterResponse on the next event loop turn (setImmediate)
    await new Promise((resolve) => setImmediate(resolve));

    const entries = sink.parseEntries();
    const completed = entries.find((e) => e.msg === "request completed");
    expect(completed).toBeDefined();
    expect(completed?.request_id).toBe("req-life-1");
    expect(completed?.method).toBe("GET");
    expect(completed?.path).toBe("/api/v1");
    expect(completed?.status).toBe(200);
    expect(completed?.ip).toBe("203.0.113.55");
    expect(typeof completed?.duration_ms).toBe("number");
    expect(sink.raw()).not.toContain("do_not_log_me");
    expect(sink.raw()).not.toContain("ignore_me");
  });

  it("sanitizes DSN credentials in unexpected errors", () => {
    const sanitized = sanitizeErrorForLog(
      new Error("connect failed: redis://default:secret_redis_pw@redis:6379/0"),
    );
    expect(sanitized.name).toBe("Error");
    expect(sanitized.message).toBe(
      "connect failed: redis://[REDACTED]@redis:6379/0",
    );
  });
});
