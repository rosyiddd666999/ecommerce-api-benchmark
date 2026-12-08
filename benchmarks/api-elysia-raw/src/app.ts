import { Elysia, t } from "elysia";
import type { RawBenchmarkConfig } from "./config";
import {
  ALLOWED_PRODUCT_SORTS,
  BenchmarkAppError,
  computeCanonicalOrderPayloadHash,
  type ProductSort,
  type RawBenchmarkStore,
} from "./store";

const APP_VERSION = "0.1.0";
const MAX_IDEMPOTENCY_KEY_LENGTH = 100;

const ShippingAddressSchema = t.Object(
  {
    recipient: t.String({ minLength: 2, maxLength: 150 }),
    phone: t.String({ minLength: 8, maxLength: 32 }),
    street: t.String({ minLength: 3, maxLength: 255 }),
    city: t.String({ minLength: 2, maxLength: 100 }),
    postal_code: t.String({ minLength: 3, maxLength: 20 }),
    country: t.String({ minLength: 2, maxLength: 2 }),
  },
  { additionalProperties: false },
);

function parseOptionalInt(
  raw: string | undefined,
  field: string,
  min: number,
  max?: number,
): number | undefined {
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  const parsed = Number(raw);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < min ||
    (max !== undefined && parsed > max)
  ) {
    const rangeMsg =
      max !== undefined
        ? `Expected integer between ${min} and ${max}`
        : `Expected integer >= ${min}`;
    throw new BenchmarkAppError(
      400,
      "VALIDATION_ERROR",
      "Request validation failed",
      [{ path: `query.${field}`, message: rangeMsg }],
    );
  }
  return parsed;
}

function resolveBenchmarkUserId(
  request: Request,
  benchmarkMode: boolean,
): number {
  if (!benchmarkMode) {
    throw new BenchmarkAppError(
      401,
      "UNAUTHENTICATED",
      "Authentication required",
    );
  }
  const rawUserId = request.headers.get("x-benchmark-user")?.trim() ?? "";
  const userId = Number(rawUserId);
  if (!rawUserId || !Number.isSafeInteger(userId) || userId < 1) {
    throw new BenchmarkAppError(
      401,
      "UNAUTHENTICATED",
      "Authentication required",
    );
  }
  return userId;
}

export function createRawBenchmarkApp(deps: {
  config: RawBenchmarkConfig;
  store: RawBenchmarkStore;
}) {
  const { config, store } = deps;

  return new Elysia({ name: "api-elysia-raw" })
    .onError(({ code, error, request, set }) => {
      const requestId =
        request.headers.get("x-request-id")?.trim() || crypto.randomUUID();
      set.headers["x-request-id"] = requestId;

      if (error instanceof BenchmarkAppError) {
        set.status = error.statusCode;
        return {
          error: {
            code: error.code,
            message: error.message,
            request_id: requestId,
            ...(error.details ? { details: error.details } : {}),
          },
        };
      }

      if (code === "VALIDATION" || code === "PARSE") {
        set.status = 400;
        return {
          error: {
            code: "VALIDATION_ERROR",
            message: "Request validation failed",
            request_id: requestId,
          },
        };
      }

      if (code === "NOT_FOUND") {
        set.status = 404;
        return {
          error: {
            code: "NOT_FOUND",
            message: "Route not found",
            request_id: requestId,
          },
        };
      }

      set.status = 500;
      return {
        error: {
          code: "INTERNAL_ERROR",
          message: "Internal server error",
          request_id: requestId,
        },
      };
    })
    .get("/health", () => ({
      status: "ok" as const,
      uptime_seconds: Math.floor(process.uptime()),
      version: APP_VERSION,
    }))
    .get(
      "/api/v1/products",
      async ({ query }) => {
        const page = parseOptionalInt(query.page, "page", 1, 10_000) ?? 1;
        const limit = parseOptionalInt(query.limit, "limit", 1, 100) ?? 20;
        const categoryId = parseOptionalInt(
          query.category_id,
          "category_id",
          1,
        );
        const minPrice = parseOptionalInt(query.min_price, "min_price", 0);
        const maxPrice = parseOptionalInt(query.max_price, "max_price", 0);

        if (
          minPrice !== undefined &&
          maxPrice !== undefined &&
          minPrice > maxPrice
        ) {
          throw new BenchmarkAppError(
            400,
            "VALIDATION_ERROR",
            "Request validation failed",
            [
              {
                path: "query.min_price",
                message: "min_price cannot exceed max_price",
              },
            ],
          );
        }

        const sortValue = (query.sort ?? "id") as ProductSort;
        if (!ALLOWED_PRODUCT_SORTS.includes(sortValue)) {
          throw new BenchmarkAppError(
            400,
            "VALIDATION_ERROR",
            "Request validation failed",
            [
              {
                path: "query.sort",
                message: `Unsupported sort '${String(query.sort)}'`,
              },
            ],
          );
        }

        return store.listProducts({
          page,
          limit,
          sort: sortValue,
          categoryId,
          minPrice,
          maxPrice,
          q: query.q,
        });
      },
      {
        query: t.Object({
          page: t.Optional(t.String()),
          limit: t.Optional(t.String()),
          sort: t.Optional(t.String()),
          category_id: t.Optional(t.String()),
          min_price: t.Optional(t.String()),
          max_price: t.Optional(t.String()),
          q: t.Optional(t.String()),
        }),
      },
    )
    .post(
      "/api/v1/orders",
      async ({ body, request, set }) => {
        const userId = resolveBenchmarkUserId(request, config.benchmarkMode);

        const rawKey = request.headers.get("idempotency-key");
        const idempotencyKey = rawKey?.trim() ?? "";
        if (
          idempotencyKey.length === 0 ||
          idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH
        ) {
          throw new BenchmarkAppError(
            400,
            "VALIDATION_ERROR",
            "Request validation failed",
            [
              {
                path: "headers.idempotency-key",
                message: `Idempotency-Key header is required (1-${MAX_IDEMPOTENCY_KEY_LENGTH} characters)`,
              },
            ],
          );
        }

        const hash = computeCanonicalOrderPayloadHash({
          items: body.items,
          shippingAddress: body.shipping_address,
          couponCode: body.coupon_code,
        });

        const order = await store.createOrder({
          userId,
          items: body.items,
          shippingAddress: body.shipping_address,
          couponCode: body.coupon_code,
          idempotencyKey,
          idempotencyPayloadHash: hash,
          shippingFlatIdr: config.shippingFlatIdr,
        });

        set.status = 201;
        return { data: order };
      },
      {
        body: t.Object(
          {
            items: t.Array(
              t.Object(
                {
                  product_id: t.Integer({ minimum: 1 }),
                  quantity: t.Integer({ minimum: 1, maximum: 100 }),
                  color: t.Optional(t.Nullable(t.String({ maxLength: 50 }))),
                },
                { additionalProperties: false },
              ),
              { minItems: 1, maxItems: 50 },
            ),
            shipping_address: ShippingAddressSchema,
            coupon_code: t.Optional(t.Nullable(t.String({ maxLength: 50 }))),
          },
          { additionalProperties: false },
        ),
      },
    );
}
