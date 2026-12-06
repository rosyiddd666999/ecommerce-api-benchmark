import { describe, expect, it } from "bun:test";
import { t } from "elysia";
import { createApp } from "../../src/app";
import {
  AppError,
  ConflictError,
  CouponInvalidError,
  ForbiddenError,
  IdempotencyConflictError,
  InsufficientStockError,
  InvalidRefreshTokenError,
  NotFoundAppError,
  RateLimitedError,
  ServiceUnavailableError,
  TokenExpiredError,
  UnauthenticatedError,
  UnprocessableError,
  ValidationAppError,
} from "../../src/errors/app-error";
import { ERROR_STATUS_BY_CODE, type ErrorCode } from "../../src/errors/codes";

interface ErrorEnvelopePayload {
  error: {
    code: string;
    message: string;
    request_id: string;
    details?: Array<{ path?: string; message: string; code?: string }>;
  };
}

describe("Typed domain errors and canonical status map", () => {
  it("maps every canonical contract error code to its expected HTTP status", () => {
    expect(ERROR_STATUS_BY_CODE).toEqual({
      VALIDATION_ERROR: 400,
      UNAUTHENTICATED: 401,
      TOKEN_EXPIRED: 401,
      INVALID_REFRESH_TOKEN: 401,
      FORBIDDEN: 403,
      NOT_FOUND: 404,
      CONFLICT: 409,
      INSUFFICIENT_STOCK: 409,
      COUPON_INVALID: 409,
      IDEMPOTENCY_CONFLICT: 409,
      UNPROCESSABLE: 422,
      RATE_LIMITED: 429,
      INTERNAL_ERROR: 500,
      SERVICE_UNAVAILABLE: 503,
    });

    const cases: Array<[AppError, number, ErrorCode]> = [
      [new ValidationAppError(), 400, "VALIDATION_ERROR"],
      [new UnauthenticatedError(), 401, "UNAUTHENTICATED"],
      [new TokenExpiredError(), 401, "TOKEN_EXPIRED"],
      [new InvalidRefreshTokenError(), 401, "INVALID_REFRESH_TOKEN"],
      [new ForbiddenError(), 403, "FORBIDDEN"],
      [new NotFoundAppError(), 404, "NOT_FOUND"],
      [new ConflictError(), 409, "CONFLICT"],
      [new InsufficientStockError(), 409, "INSUFFICIENT_STOCK"],
      [new CouponInvalidError(), 409, "COUPON_INVALID"],
      [new IdempotencyConflictError(), 409, "IDEMPOTENCY_CONFLICT"],
      [new UnprocessableError(), 422, "UNPROCESSABLE"],
      [new RateLimitedError(), 429, "RATE_LIMITED"],
      [new ServiceUnavailableError(), 503, "SERVICE_UNAVAILABLE"],
    ];

    for (const [err, expectedStatus, expectedCode] of cases) {
      expect(err).toBeInstanceOf(AppError);
      expect(err).toBeInstanceOf(Error);
      expect(err.status).toBe(expectedStatus);
      expect(err.code).toBe(expectedCode);
    }
  });
});

describe("Global error envelope handler", () => {
  it("maps unknown routes to 404 NOT_FOUND with echoed safe X-Request-Id", async () => {
    const app = createApp();
    const res = await app.handle(
      new Request("http://localhost/api/v1/does-not-exist", {
        headers: { "X-Request-Id": "req_safe-123.abc" },
      }),
    );

    expect(res.status).toBe(404);
    expect(res.headers.get("x-request-id")).toBe("req_safe-123.abc");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");

    const payload = (await res.json()) as ErrorEnvelopePayload;
    expect(payload).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Resource not found",
        request_id: "req_safe-123.abc",
      },
    });
  });

  it("generates request_id when X-Request-Id is missing or unsafe", async () => {
    const app = createApp();
    const res = await app.handle(
      new Request("http://localhost/unknown-path", {
        headers: { "X-Request-Id": "bad/header value with spaces" },
      }),
    );

    expect(res.status).toBe(404);
    const payload = (await res.json()) as ErrorEnvelopePayload;
    expect(payload.error.request_id).toMatch(/^req_/);
    expect(res.headers.get("x-request-id")).toBe(payload.error.request_id);
  });

  it("maps Elysia validation errors to 400 VALIDATION_ERROR with sanitized details", async () => {
    const app = createApp().post("/api/v1/_test/validate", ({ body }) => body, {
      body: t.Object({
        email: t.String({ format: "email" }),
        password: t.String({ minLength: 8 }),
      }),
    });

    const res = await app.handle(
      new Request("http://localhost/api/v1/_test/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "not-an-email",
          password: "secret_short_value",
        }),
      }),
    );

    expect(res.status).toBe(400);
    const payload = (await res.json()) as ErrorEnvelopePayload;
    expect(payload.error.code).toBe("VALIDATION_ERROR");
    expect(payload.error.message).toBe("Request validation failed");
    expect(payload.error.request_id).toMatch(/^req_/);
    expect(payload.error.details?.length).toBeGreaterThan(0);
    expect(payload.error.details?.some((d) => d.path === "body.email")).toBe(
      true,
    );
    expect(JSON.stringify(payload)).not.toContain("secret_short_value");
  });

  it("maps malformed JSON payloads to 400 VALIDATION_ERROR", async () => {
    const app = createApp().post("/api/v1/_test/parse", ({ body }) => body, {
      body: t.Object({ name: t.String() }),
    });

    const res = await app.handle(
      new Request("http://localhost/api/v1/_test/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{invalid-json",
      }),
    );

    expect(res.status).toBe(400);
    const payload = (await res.json()) as ErrorEnvelopePayload;
    expect(payload.error.code).toBe("VALIDATION_ERROR");
    expect(payload.error.request_id).toMatch(/^req_/);
  });

  it("maps thrown AppError subclasses using their canonical status and details", async () => {
    const app = createApp().get("/api/v1/_test/stock", () => {
      throw new InsufficientStockError("Not enough units available", {
        details: [{ path: "items.0.quantity", message: "Only 2 remaining" }],
      });
    });

    const res = await app.handle(
      new Request("http://localhost/api/v1/_test/stock"),
    );
    expect(res.status).toBe(409);

    const payload = (await res.json()) as ErrorEnvelopePayload;
    expect(payload.error.code).toBe("INSUFFICIENT_STOCK");
    expect(payload.error.message).toBe("Not enough units available");
    expect(payload.error.details).toEqual([
      { path: "items.0.quantity", message: "Only 2 remaining" },
    ]);
    expect(payload.error.request_id).toMatch(/^req_/);
  });

  it("maps unexpected errors to 500 INTERNAL_ERROR without leaking stack traces, SQL, or secrets", async () => {
    const captured: Array<{ error: unknown; requestId: string }> = [];
    const app = createApp({
      onUnexpectedError: (error, requestId) => {
        captured.push({ error, requestId });
      },
    }).get("/api/v1/_test/boom", () => {
      throw new Error(
        "ER_ACCESS_DENIED_ERROR: mysql://app:super_secret_password@mysql:3306/ecommerce",
      );
    });

    const res = await app.handle(
      new Request("http://localhost/api/v1/_test/boom"),
    );
    expect(res.status).toBe(500);

    const text = await res.text();
    const payload = JSON.parse(text) as ErrorEnvelopePayload;
    expect(payload).toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
        request_id: payload.error.request_id,
      },
    });
    expect(text).not.toContain("ER_ACCESS_DENIED_ERROR");
    expect(text).not.toContain("super_secret_password");
    expect(text).not.toContain("error-handler.test.ts");
    expect(captured).toHaveLength(1);
    expect(captured[0]?.requestId).toBe(payload.error.request_id);
  });
});
