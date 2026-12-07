import {
  assertCheckoutOrderPayload,
  assertErrorEnvelope,
  assertHealthPayload,
  assertProductsListPayload,
  computeCheckoutTotals,
  makeBenchmarkOrderPayload,
} from "./contracts";

export interface LiveContractOptions {
  benchmarkUserId?: string;
  shippingFlatIdr?: number;
  expectRejectBenchmarkHeader?: boolean;
}

export async function runLiveHttpContractSuite(
  rawBaseUrl: string,
  options: LiveContractOptions = {},
): Promise<{ checkedEndpoints: string[]; orderId: number }> {
  const baseUrl = rawBaseUrl.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
  const apiUrl = `${baseUrl}/api/v1`;
  const userId = options.benchmarkUserId ?? "1";

  // 1. GET /health
  const healthRes = await fetch(`${baseUrl}/health`);
  if (healthRes.status !== 200) {
    throw new Error(`GET /health expected 200, got ${healthRes.status}`);
  }
  assertHealthPayload(await healthRes.json());

  // 2. GET /api/v1/products?category_id=1&page=1&limit=20&sort=id
  const listRes = await fetch(
    `${apiUrl}/products?category_id=1&page=1&limit=20&sort=id`,
  );
  if (listRes.status !== 200) {
    throw new Error(`GET /api/v1/products expected 200, got ${listRes.status}`);
  }
  const listBody = assertProductsListPayload(await listRes.json(), 20);
  const firstProduct = listBody.data[0];
  if (!firstProduct) {
    throw new Error("Expected at least one seeded product in category 1");
  }

  // 3. Invalid products query -> 400 VALIDATION_ERROR
  const badQueryRes = await fetch(`${apiUrl}/products?limit=999`);
  if (badQueryRes.status !== 400) {
    throw new Error(
      `GET /api/v1/products?limit=999 expected 400, got ${badQueryRes.status}`,
    );
  }
  assertErrorEnvelope(await badQueryRes.json(), "VALIDATION_ERROR");

  // 4. Unauthenticated POST /api/v1/orders without X-Benchmark-User -> 401 UNAUTHENTICATED
  const unauthRes = await fetch(`${apiUrl}/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": `contract-unauth-${crypto.randomUUID()}`,
    },
    body: JSON.stringify(makeBenchmarkOrderPayload(firstProduct.id, 1)),
  });
  if (unauthRes.status !== 401) {
    throw new Error(
      `POST /orders without auth expected 401, got ${unauthRes.status}`,
    );
  }
  assertErrorEnvelope(await unauthRes.json(), "UNAUTHENTICATED");

  if (options.expectRejectBenchmarkHeader) {
    const bypassRes = await fetch(`${apiUrl}/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Benchmark-User": userId,
        "Idempotency-Key": `contract-bypass-${crypto.randomUUID()}`,
      },
      body: JSON.stringify(makeBenchmarkOrderPayload(firstProduct.id, 1)),
    });
    if (bypassRes.status !== 401) {
      throw new Error(
        `POST /orders with X-Benchmark-User when disabled expected 401, got ${bypassRes.status}`,
      );
    }
    assertErrorEnvelope(await bypassRes.json(), "UNAUTHENTICATED");
    return {
      checkedEndpoints: [
        "/health",
        "/api/v1/products",
        "/api/v1/orders (auth guard)",
      ],
      orderId: 0,
    };
  }

  // 5. Missing Idempotency-Key -> 400 VALIDATION_ERROR
  const missingIdemRes = await fetch(`${apiUrl}/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Benchmark-User": userId,
    },
    body: JSON.stringify(makeBenchmarkOrderPayload(firstProduct.id, 1)),
  });
  if (missingIdemRes.status !== 400) {
    throw new Error(
      `POST /orders missing Idempotency-Key expected 400, got ${missingIdemRes.status}`,
    );
  }
  assertErrorEnvelope(await missingIdemRes.json(), "VALIDATION_ERROR");

  // 6. Invalid payload -> 400 VALIDATION_ERROR
  const invalidBodyRes = await fetch(`${apiUrl}/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Benchmark-User": userId,
      "Idempotency-Key": `contract-invalid-${crypto.randomUUID()}`,
    },
    body: JSON.stringify({ items: [] }),
  });
  if (invalidBodyRes.status !== 400) {
    throw new Error(
      `POST /orders invalid body expected 400, got ${invalidBodyRes.status}`,
    );
  }
  assertErrorEnvelope(await invalidBodyRes.json(), "VALIDATION_ERROR");

  // 7. Missing product -> 404 NOT_FOUND
  const missingProductRes = await fetch(`${apiUrl}/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Benchmark-User": userId,
      "Idempotency-Key": `contract-404-${crypto.randomUUID()}`,
    },
    body: JSON.stringify(makeBenchmarkOrderPayload(999_999_999, 1)),
  });
  if (missingProductRes.status !== 404) {
    throw new Error(
      `POST /orders unknown product expected 404, got ${missingProductRes.status}`,
    );
  }
  assertErrorEnvelope(await missingProductRes.json(), "NOT_FOUND");

  // 8. Valid POST /api/v1/orders + mathematical parity
  const idempotencyKey = `contract-ok-${crypto.randomUUID()}`;
  const orderPayload = makeBenchmarkOrderPayload(firstProduct.id, 2, "black");
  const createRes = await fetch(`${apiUrl}/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Benchmark-User": userId,
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(orderPayload),
  });
  if (createRes.status !== 201) {
    throw new Error(`POST /orders expected 201, got ${createRes.status}`);
  }
  const created = assertCheckoutOrderPayload(await createRes.json());
  const expectedUnitPrice =
    firstProduct.price_after_discount ?? firstProduct.price;
  const expectedTotals = computeCheckoutTotals({
    unitPrice: expectedUnitPrice,
    quantity: 2,
    shippingFlatIdr: options.shippingFlatIdr,
  });
  if (
    created.data.subtotal !== expectedTotals.subtotal ||
    created.data.tax !== expectedTotals.tax ||
    created.data.shipping_price !== expectedTotals.shipping_price ||
    created.data.total !== expectedTotals.total
  ) {
    throw new Error(
      `Order math mismatch: got ${JSON.stringify(created.data)}, expected ${JSON.stringify(expectedTotals)}`,
    );
  }

  // 9. Idempotent replay -> 201 with same order ID
  const replayRes = await fetch(`${apiUrl}/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Benchmark-User": userId,
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(orderPayload),
  });
  if (replayRes.status !== 201) {
    throw new Error(
      `POST /orders replay expected 201, got ${replayRes.status}`,
    );
  }
  const replayed = assertCheckoutOrderPayload(await replayRes.json());
  if (replayed.data.id !== created.data.id) {
    throw new Error(
      `Idempotent replay order ID mismatch: created ${created.data.id}, replayed ${replayed.data.id}`,
    );
  }

  // 10. Idempotency conflict -> 409 IDEMPOTENCY_CONFLICT
  const conflictRes = await fetch(`${apiUrl}/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Benchmark-User": userId,
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(
      makeBenchmarkOrderPayload(firstProduct.id, 3, "black"),
    ),
  });
  if (conflictRes.status !== 409) {
    throw new Error(
      `POST /orders conflict expected 409, got ${conflictRes.status}`,
    );
  }
  assertErrorEnvelope(await conflictRes.json(), "IDEMPOTENCY_CONFLICT");

  return {
    checkedEndpoints: [
      "/health",
      "/api/v1/products",
      "/api/v1/orders",
      "idempotency replay & conflict",
    ],
    orderId: created.data.id,
  };
}
