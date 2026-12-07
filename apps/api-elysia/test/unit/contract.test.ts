import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";
import { hashPassword } from "../../src/auth/password";
import { ERROR_STATUS_BY_CODE, type ErrorCode } from "../../src/errors/codes";
import { bearerAuthHeader } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    request_id: string;
    details?: Array<{ path?: string; message: string }>;
  };
}

function assertErrorEnvelope(
  body: unknown,
  expectedCode: ErrorCode,
): asserts body is ErrorEnvelope {
  expect(body).toBeObject();
  const obj = body as ErrorEnvelope;
  expect(obj.error).toBeObject();
  expect(obj.error.code).toBe(expectedCode);
  expect(typeof obj.error.message).toBe("string");
  expect(obj.error.message.length).toBeGreaterThan(0);
  expect(typeof obj.error.request_id).toBe("string");
  expect(obj.error.request_id.length).toBeGreaterThan(0);
}

describe("API Error Envelope & Benchmark Schema Contracts (unit)", () => {
  it("enforces canonical { error: { code, message, request_id } } envelopes across 4xx classes", async () => {
    const { app, jwt, categories, products, users } = createTestAppBundle({
      rateLimitConfig: {
        enabled: true,
        windowSeconds: 60,
        limits: { auth: 2, orders: 10, products: 10, api: 10 },
      },
    });

    const cat = await categories.create({ name: "Audio" });
    const prod = await products.create({
      categoryId: cat.id,
      title: "Studio Monitor",
      description: "Reference nearfield monitor",
      price: 2_000_000,
      quantity: 10,
      colors: ["black"],
      active: true,
    });
    const passwordHash = await hashPassword("HorseBatteryStaple1!");
    const customer = await users.createCustomer({
      name: "Contract Buyer",
      email: "contract-buyer@example.test",
      passwordHash,
    });
    const token = await jwt.signAccessToken({
      userId: customer.id,
      role: "customer",
      sid: "contract-sid-1",
    });
    const customerHeaders = bearerAuthHeader(token);

    // 400 VALIDATION_ERROR
    const invalidRes = await app.handle(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "not-an-email" }),
      }),
    );
    expect(invalidRes.status).toBe(ERROR_STATUS_BY_CODE.VALIDATION_ERROR);
    assertErrorEnvelope(await invalidRes.json(), "VALIDATION_ERROR");

    // 401 UNAUTHENTICATED
    const unauthRes = await app.handle(
      new Request("http://localhost/api/v1/orders"),
    );
    expect(unauthRes.status).toBe(ERROR_STATUS_BY_CODE.UNAUTHENTICATED);
    assertErrorEnvelope(await unauthRes.json(), "UNAUTHENTICATED");

    // 403 FORBIDDEN (customer calls admin endpoint)
    const forbiddenRes = await app.handle(
      new Request("http://localhost/api/v1/categories", {
        method: "POST",
        headers: {
          ...customerHeaders,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Blocked" }),
      }),
    );
    expect(forbiddenRes.status).toBe(ERROR_STATUS_BY_CODE.FORBIDDEN);
    assertErrorEnvelope(await forbiddenRes.json(), "FORBIDDEN");

    // 404 NOT_FOUND
    const notFoundRes = await app.handle(
      new Request("http://localhost/api/v1/products/999999"),
    );
    expect(notFoundRes.status).toBe(ERROR_STATUS_BY_CODE.NOT_FOUND);
    assertErrorEnvelope(await notFoundRes.json(), "NOT_FOUND");

    // 409 IDEMPOTENCY_CONFLICT (reusing same key with different payload)
    const payloadA = {
      items: [{ product_id: prod.id, quantity: 1, color: "black" }],
      shipping_address: {
        recipient: "Contract Buyer",
        phone: "0812345678",
        street: "Jl. Contract 1",
        city: "Jakarta",
        postal_code: "10110",
        country: "ID",
      },
    };
    const firstOrder = await app.handle(
      new Request("http://localhost/api/v1/orders", {
        method: "POST",
        headers: {
          ...customerHeaders,
          "content-type": "application/json",
          "idempotency-key": "contract-idem-1",
        },
        body: JSON.stringify(payloadA),
      }),
    );
    expect(firstOrder.status).toBe(201);

    const conflictOrder = await app.handle(
      new Request("http://localhost/api/v1/orders", {
        method: "POST",
        headers: {
          ...customerHeaders,
          "content-type": "application/json",
          "idempotency-key": "contract-idem-1",
        },
        body: JSON.stringify({
          ...payloadA,
          items: [{ product_id: prod.id, quantity: 2, color: "black" }],
        }),
      }),
    );
    expect(conflictOrder.status).toBe(
      ERROR_STATUS_BY_CODE.IDEMPOTENCY_CONFLICT,
    );
    assertErrorEnvelope(await conflictOrder.json(), "IDEMPOTENCY_CONFLICT");

    // 429 RATE_LIMITED on 3rd valid-schema auth request (auth limit = 2)
    const loginPayload = JSON.stringify({
      email: "rate@example.test",
      password: "Password123!",
    });
    for (let i = 0; i < 2; i++) {
      await app.handle(
        new Request("http://localhost/api/v1/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: loginPayload,
        }),
      );
    }
    const rateLimitedRes = await app.handle(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: loginPayload,
      }),
    );
    expect(rateLimitedRes.status).toBe(ERROR_STATUS_BY_CODE.RATE_LIMITED);
    assertErrorEnvelope(await rateLimitedRes.json(), "RATE_LIMITED");
  });

  it("validates documented benchmark response schemas and rejects X-Benchmark-User auth bypass", async () => {
    const { app, jwt, categories, products, users } = createTestAppBundle();
    const cat = await categories.create({ name: "Keyboards" });
    const prod = await products.create({
      categoryId: cat.id,
      title: "Mech 75%",
      description: "Gasket-mount 75% mechanical keyboard",
      price: 1_250_000,
      quantity: 25,
      colors: ["black"],
      active: true,
    });
    const passwordHash = await hashPassword("HorseBatteryStaple1!");
    const customer = await users.createCustomer({
      name: "Bench Buyer",
      email: "bench-buyer@example.test",
      passwordHash,
    });
    const token = await jwt.signAccessToken({
      userId: customer.id,
      role: "customer",
      sid: "bench-sid-1",
    });
    const customerHeaders = bearerAuthHeader(token);

    // 1. GET /health benchmark contract
    const healthRes = await app.handle(new Request("http://localhost/health"));
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as Record<string, unknown>;
    expect(healthBody.status).toBe("ok");
    expect(typeof healthBody.uptime_seconds).toBe("number");
    expect(typeof healthBody.version).toBe("string");

    // 2. GET /api/v1/products benchmark read contract
    const listRes = await app.handle(
      new Request(
        `http://localhost/api/v1/products?category_id=${cat.id}&page=1&limit=20&sort=id`,
      ),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      data: Array<Record<string, unknown>>;
      meta: Record<string, number>;
    };
    expect(Array.isArray(listBody.data)).toBe(true);
    expect(listBody.data).toHaveLength(1);
    expect(listBody.meta).toEqual({
      page: 1,
      limit: 20,
      total: 1,
      total_pages: 1,
    });
    const firstItem = listBody.data[0];
    expect(typeof firstItem?.id).toBe("number");
    expect(typeof firstItem?.title).toBe("string");
    expect(typeof firstItem?.slug).toBe("string");
    expect(typeof firstItem?.price).toBe("number");
    expect(typeof firstItem?.quantity).toBe("number");
    expect(typeof firstItem?.active).toBe("boolean");

    // 3. X-Benchmark-User MUST NOT bypass JWT authentication in production app
    const orderPayload = {
      items: [{ product_id: prod.id, quantity: 1, color: "black" }],
      shipping_address: {
        recipient: "Benchmark User",
        phone: "0800000000",
        street: "Jl. Benchmark 1",
        city: "Bandung",
        postal_code: "40123",
        country: "ID",
      },
    };
    const bypassAttempt = await app.handle(
      new Request("http://localhost/api/v1/orders", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Benchmark-User": "1",
          "Idempotency-Key": "bench-bypass-attempt",
        },
        body: JSON.stringify(orderPayload),
      }),
    );
    expect(bypassAttempt.status).toBe(401);
    assertErrorEnvelope(await bypassAttempt.json(), "UNAUTHENTICATED");

    // 4. POST /api/v1/orders benchmark write contract (authenticated)
    const orderRes = await app.handle(
      new Request("http://localhost/api/v1/orders", {
        method: "POST",
        headers: {
          ...customerHeaders,
          "content-type": "application/json",
          "Idempotency-Key": "bench-auth-valid-1",
        },
        body: JSON.stringify(orderPayload),
      }),
    );
    expect(orderRes.status).toBe(201);
    const orderBody = (await orderRes.json()) as {
      data: Record<string, unknown>;
    };
    expect(typeof orderBody.data.id).toBe("number");
    expect(orderBody.data.status).toBe("pending");
    expect(orderBody.data.payment_status).toBe("pending");
    expect(typeof orderBody.data.subtotal).toBe("number");
    expect(typeof orderBody.data.tax).toBe("number");
    expect(typeof orderBody.data.total).toBe("number");
    expect(orderBody.data.payment).toBeObject();

    // Ensure createApp defaults never weaken /metrics gate
    const defaultApp = createApp();
    const metricsRes = await defaultApp.handle(
      new Request("http://localhost/metrics"),
    );
    expect(metricsRes.status).toBe(404);
  });
});
