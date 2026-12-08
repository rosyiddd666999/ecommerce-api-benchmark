import crypto from "k6/crypto";

export function uuidv4() {
  const bytes = new Uint8Array(crypto.randomBytes(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function resolveRootBase(rawBaseUrl) {
  const clean = (rawBaseUrl || "http://127.0.0.1:3000/api/v1").replace(
    /\/+$/,
    "",
  );
  return clean.endsWith("/api/v1") ? clean.slice(0, -"/api/v1".length) : clean;
}

export function resolveApiBase(rawBaseUrl) {
  const root = resolveRootBase(rawBaseUrl);
  return `${root}/api/v1`;
}

export function buildOrderPayload(productId) {
  return JSON.stringify({
    items: [{ product_id: productId, quantity: 1, color: "black" }],
    shipping_address: {
      recipient: "Benchmark",
      phone: "0800000000",
      street: "Jl. Benchmark 1",
      city: "Bandung",
      postal_code: "40123",
      country: "ID",
    },
  });
}

export function buildOrderHeaders({
  authToken,
  benchmarkUserId,
  idempotencyKey,
}) {
  const headers = {
    "Content-Type": "application/json",
    "Idempotency-Key": idempotencyKey,
  };

  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  } else {
    headers["X-Benchmark-User"] = String(benchmarkUserId || "1");
  }

  return headers;
}
