import { createHash } from "node:crypto";

export const DEFAULT_SHIPPING_FLAT_IDR = 15_000;
export const TAX_RATE = 0.02;
export const BENCH_PRODUCT_ID_MIN = 1;
export const BENCH_PRODUCT_ID_MAX = 100;
export const BENCH_SEEDED_STOCK = 1_000_000;

export const ALLOWED_ERROR_CODES = [
  "VALIDATION_ERROR",
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "INSUFFICIENT_STOCK",
  "COUPON_INVALID",
  "IDEMPOTENCY_CONFLICT",
  "RATE_LIMITED",
  "UNPROCESSABLE",
  "INTERNAL_ERROR",
  "SERVICE_UNAVAILABLE",
] as const;

export type ContractErrorCode = (typeof ALLOWED_ERROR_CODES)[number];

export interface ContractErrorEnvelope {
  error: {
    code: ContractErrorCode;
    message: string;
    request_id: string;
    details?: Array<{ path?: string; message: string }>;
  };
}

export interface ContractHealthResponse {
  status: "ok";
  uptime_seconds: number;
  version: string;
}

export interface ContractProductCategory {
  id: number;
  name: string;
  slug: string;
}

export interface ContractProduct {
  id: number;
  title: string;
  slug: string;
  description: string;
  price: number;
  price_after_discount: number | null;
  quantity: number;
  sold: number;
  colors: string[];
  category_id: number;
  category: ContractProductCategory;
  image_cover_url: string | null;
  images: string[];
  ratings_average: number | null;
  ratings_quantity: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ContractPaginationMeta {
  page: number;
  limit: number;
  total: number;
  total_pages: number;
}

export interface ContractProductsListResponse {
  data: ContractProduct[];
  meta: ContractPaginationMeta;
}

export interface ContractCheckoutItemInput {
  product_id: number;
  quantity: number;
  color?: string | null;
}

export interface ContractShippingAddress {
  recipient: string;
  phone: string;
  street: string;
  city: string;
  postal_code: string;
  country: string;
}

export interface ContractCheckoutRequest {
  items: ContractCheckoutItemInput[];
  shipping_address: ContractShippingAddress;
  coupon_code?: string | null;
}

export interface ContractCheckoutResponse {
  data: {
    id: number;
    status: string;
    payment_status: string;
    subtotal: number;
    discount: number;
    tax: number;
    shipping_price: number;
    total: number;
    payment: {
      provider: "mock" | "stripe";
      checkout_url: string;
      session_id: string;
    };
  };
}

export function computeCheckoutTax(subtotal: number, discount = 0): number {
  const taxable = Math.max(0, subtotal - discount);
  return Math.round(taxable * TAX_RATE);
}

export function computeCheckoutTotals(input: {
  unitPrice: number;
  quantity: number;
  shippingFlatIdr?: number;
  discount?: number;
}): {
  subtotal: number;
  discount: number;
  tax: number;
  shipping_price: number;
  total: number;
} {
  const subtotal = input.unitPrice * input.quantity;
  const discount = input.discount ?? 0;
  const tax = computeCheckoutTax(subtotal, discount);
  const shipping_price = input.shippingFlatIdr ?? DEFAULT_SHIPPING_FLAT_IDR;
  const total = Math.max(0, subtotal - discount) + tax + shipping_price;
  return { subtotal, discount, tax, shipping_price, total };
}

export function computeCanonicalOrderPayloadHash(
  payload: Partial<ContractCheckoutRequest>,
): string {
  const canonical = {
    mode: payload.items !== undefined ? "direct" : "cart",
    items:
      payload.items !== undefined
        ? payload.items.map((item) => ({
            product_id: item.product_id,
            quantity: item.quantity,
            color: item.color?.trim() || null,
          }))
        : null,
    shipping_address: payload.shipping_address
      ? {
          recipient: payload.shipping_address.recipient.trim(),
          phone: payload.shipping_address.phone.trim(),
          street: payload.shipping_address.street.trim(),
          city: payload.shipping_address.city.trim(),
          postal_code: payload.shipping_address.postal_code.trim(),
          country: payload.shipping_address.country.trim().toUpperCase(),
        }
      : null,
    coupon_code: payload.coupon_code?.trim().toUpperCase() || null,
  };

  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function makeBenchmarkOrderPayload(
  productId = 1,
  quantity = 1,
  color = "black",
): ContractCheckoutRequest {
  return {
    items: [{ product_id: productId, quantity, color }],
    shipping_address: {
      recipient: "Benchmark",
      phone: "0800000000",
      street: "Jl. Benchmark 1",
      city: "Bandung",
      postal_code: "40123",
      country: "ID",
    },
  };
}

function assertRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function assertFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number`);
  }
  return value;
}

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

export function assertHealthPayload(body: unknown): ContractHealthResponse {
  const obj = assertRecord(body, "health");
  if (obj.status !== "ok") {
    throw new Error(`health.status must be 'ok', got ${String(obj.status)}`);
  }
  const uptime = assertFiniteNumber(
    obj.uptime_seconds,
    "health.uptime_seconds",
  );
  if (uptime < 0) {
    throw new Error("health.uptime_seconds must be >= 0");
  }
  const version = assertNonEmptyString(obj.version, "health.version");
  return { status: "ok", uptime_seconds: uptime, version };
}

export function assertErrorEnvelope(
  body: unknown,
  expectedCode: ContractErrorCode,
): ContractErrorEnvelope {
  const obj = assertRecord(body, "errorEnvelope");
  const err = assertRecord(obj.error, "errorEnvelope.error");
  if (err.code !== expectedCode) {
    throw new Error(
      `errorEnvelope.error.code must be '${expectedCode}', got '${String(err.code)}'`,
    );
  }
  assertNonEmptyString(err.message, "errorEnvelope.error.message");
  assertNonEmptyString(err.request_id, "errorEnvelope.error.request_id");
  return obj as unknown as ContractErrorEnvelope;
}

export function assertProductShape(
  value: unknown,
  label = "product",
): ContractProduct {
  const p = assertRecord(value, label);
  assertFiniteNumber(p.id, `${label}.id`);
  assertNonEmptyString(p.title, `${label}.title`);
  assertNonEmptyString(p.slug, `${label}.slug`);
  if (typeof p.description !== "string") {
    throw new Error(`${label}.description must be a string`);
  }
  assertFiniteNumber(p.price, `${label}.price`);
  if (
    p.price_after_discount !== null &&
    typeof p.price_after_discount !== "number"
  ) {
    throw new Error(`${label}.price_after_discount must be number or null`);
  }
  assertFiniteNumber(p.quantity, `${label}.quantity`);
  assertFiniteNumber(p.sold, `${label}.sold`);
  if (!Array.isArray(p.colors)) {
    throw new Error(`${label}.colors must be an array`);
  }
  assertFiniteNumber(p.category_id, `${label}.category_id`);
  const cat = assertRecord(p.category, `${label}.category`);
  assertFiniteNumber(cat.id, `${label}.category.id`);
  assertNonEmptyString(cat.name, `${label}.category.name`);
  assertNonEmptyString(cat.slug, `${label}.category.slug`);
  if (p.image_cover_url !== null && typeof p.image_cover_url !== "string") {
    throw new Error(`${label}.image_cover_url must be string or null`);
  }
  if (!Array.isArray(p.images)) {
    throw new Error(`${label}.images must be an array`);
  }
  if (p.ratings_average !== null && typeof p.ratings_average !== "number") {
    throw new Error(`${label}.ratings_average must be number or null`);
  }
  assertFiniteNumber(p.ratings_quantity, `${label}.ratings_quantity`);
  if (typeof p.active !== "boolean") {
    throw new Error(`${label}.active must be a boolean`);
  }
  assertNonEmptyString(p.created_at, `${label}.created_at`);
  assertNonEmptyString(p.updated_at, `${label}.updated_at`);
  return p as unknown as ContractProduct;
}

export function assertProductsListPayload(
  body: unknown,
  expectedLimit?: number,
): ContractProductsListResponse {
  const obj = assertRecord(body, "productsList");
  if (!Array.isArray(obj.data)) {
    throw new Error("productsList.data must be an array");
  }
  if (expectedLimit !== undefined && obj.data.length !== expectedLimit) {
    throw new Error(
      `productsList.data length must be ${expectedLimit}, got ${obj.data.length}`,
    );
  }
  obj.data.forEach((item, idx) => {
    assertProductShape(item, `productsList.data[${idx}]`);
  });

  const meta = assertRecord(obj.meta, "productsList.meta");
  assertFiniteNumber(meta.page, "productsList.meta.page");
  assertFiniteNumber(meta.limit, "productsList.meta.limit");
  assertFiniteNumber(meta.total, "productsList.meta.total");
  assertFiniteNumber(meta.total_pages, "productsList.meta.total_pages");
  return obj as unknown as ContractProductsListResponse;
}

export function assertCheckoutOrderPayload(
  body: unknown,
): ContractCheckoutResponse {
  const obj = assertRecord(body, "checkout");
  const data = assertRecord(obj.data, "checkout.data");
  assertFiniteNumber(data.id, "checkout.data.id");
  assertNonEmptyString(data.status, "checkout.data.status");
  assertNonEmptyString(data.payment_status, "checkout.data.payment_status");
  const subtotal = assertFiniteNumber(data.subtotal, "checkout.data.subtotal");
  const discount = assertFiniteNumber(data.discount, "checkout.data.discount");
  const tax = assertFiniteNumber(data.tax, "checkout.data.tax");
  const shipping = assertFiniteNumber(
    data.shipping_price,
    "checkout.data.shipping_price",
  );
  const total = assertFiniteNumber(data.total, "checkout.data.total");

  const expectedTax = computeCheckoutTax(subtotal, discount);
  if (tax !== expectedTax) {
    throw new Error(
      `checkout.data.tax mismatch: expected ${expectedTax}, got ${tax}`,
    );
  }
  const expectedTotal = Math.max(0, subtotal - discount) + tax + shipping;
  if (total !== expectedTotal) {
    throw new Error(
      `checkout.data.total mismatch: expected ${expectedTotal}, got ${total}`,
    );
  }

  const payment = assertRecord(data.payment, "checkout.data.payment");
  if (payment.provider !== "mock" && payment.provider !== "stripe") {
    throw new Error(
      `checkout.data.payment.provider unexpected: ${String(payment.provider)}`,
    );
  }
  assertNonEmptyString(
    payment.checkout_url,
    "checkout.data.payment.checkout_url",
  );
  assertNonEmptyString(payment.session_id, "checkout.data.payment.session_id");

  return obj as unknown as ContractCheckoutResponse;
}
