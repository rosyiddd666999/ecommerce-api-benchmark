import { describe, expect, it } from "bun:test";
import { runLiveHttpContractSuite } from "./contract-runner";
import {
  assertCheckoutOrderPayload,
  assertErrorEnvelope,
  assertHealthPayload,
  assertProductsListPayload,
  computeCanonicalOrderPayloadHash,
  computeCheckoutTax,
  computeCheckoutTotals,
  DEFAULT_SHIPPING_FLAT_IDR,
  makeBenchmarkOrderPayload,
} from "./contracts";

describe("Benchmark shared contract specs", () => {
  it("computes canonical SHA-256 payload hashes deterministically regardless of whitespace or case", () => {
    const hashA = computeCanonicalOrderPayloadHash(
      makeBenchmarkOrderPayload(1, 2, "black"),
    );
    const hashB = computeCanonicalOrderPayloadHash({
      items: [{ product_id: 1, quantity: 2, color: " black " }],
      shipping_address: {
        recipient: " Benchmark ",
        phone: "0800000000",
        street: "Jl. Benchmark 1",
        city: "Bandung",
        postal_code: "40123",
        country: "id",
      },
      coupon_code: "  ",
    });

    expect(hashA).toBe(hashB);
    expect(hashA).toHaveLength(64);
  });

  it("computes rounded 2% IDR tax and shipping totals per API contract", () => {
    expect(computeCheckoutTax(100_000, 0)).toBe(2_000);
    expect(computeCheckoutTax(125, 0)).toBe(3); // 2.5 rounds half up to 3
    expect(
      computeCheckoutTotals({
        unitPrice: 250_000,
        quantity: 2,
      }),
    ).toEqual({
      subtotal: 500_000,
      discount: 0,
      tax: 10_000,
      shipping_price: DEFAULT_SHIPPING_FLAT_IDR,
      total: 525_000,
    });
  });

  it("validates health, product list, checkout, and error envelope contracts", () => {
    expect(
      assertHealthPayload({
        status: "ok",
        uptime_seconds: 12,
        version: "0.1.0",
      }),
    ).toEqual({
      status: "ok",
      uptime_seconds: 12,
      version: "0.1.0",
    });

    const list = assertProductsListPayload(
      {
        data: [
          {
            id: 1,
            title: "Product 00001",
            slug: "product-00001",
            description: "Desc",
            price: 100_000,
            price_after_discount: null,
            quantity: 1_000_000,
            sold: 0,
            colors: ["black", "white"],
            category_id: 1,
            category: { id: 1, name: "Category 01", slug: "category-01" },
            image_cover_url:
              "http://localhost:9000/ecommerce/products/1/cover.webp",
            images: [],
            ratings_average: null,
            ratings_quantity: 0,
            active: true,
            created_at: "2026-01-01T00:00:00.000Z",
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        ],
        meta: { page: 1, limit: 20, total: 100, total_pages: 5 },
      },
      1,
    );
    expect(list.data[0]?.id).toBe(1);

    const checkout = assertCheckoutOrderPayload({
      data: {
        id: 42,
        status: "pending",
        payment_status: "pending",
        subtotal: 100_000,
        discount: 0,
        tax: 2_000,
        shipping_price: DEFAULT_SHIPPING_FLAT_IDR,
        total: 117_000,
        payment: {
          provider: "mock",
          checkout_url:
            "http://localhost:3001/checkout/mock?session_id=cs_mock_42_abc&order_id=42",
          session_id: "cs_mock_42_abc",
        },
      },
    });
    expect(checkout.data.total).toBe(117_000);

    const err = assertErrorEnvelope(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid body",
          request_id: "req-123",
        },
      },
      "VALIDATION_ERROR",
    );
    expect(err.error.code).toBe("VALIDATION_ERROR");
  });

  if (process.env.BENCH_TARGET_URL) {
    it("verifies live target HTTP parity when BENCH_TARGET_URL is provided", async () => {
      const result = await runLiveHttpContractSuite(
        process.env.BENCH_TARGET_URL as string,
      );
      expect(result.orderId).toBeGreaterThan(0);
    });
  }
});
