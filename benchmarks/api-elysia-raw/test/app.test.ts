import { afterAll, describe, expect, it } from "bun:test";
import { runLiveHttpContractSuite } from "../../shared/contract-runner";
import { createRawBenchmarkApp } from "../src/app";
import { loadRawBenchmarkConfig } from "../src/config";
import {
  BenchmarkAppError,
  type CheckoutInput,
  type ProductListQuery,
  type ProductListResult,
  type PublicCheckoutOrder,
  type PublicProduct,
  type RawBenchmarkStore,
} from "../src/store";

class InMemoryBenchmarkStore implements RawBenchmarkStore {
  private readonly products: PublicProduct[] = Array.from(
    { length: 25 },
    (_, i) => {
      const id = i + 1;
      const padded = String(id).padStart(5, "0");
      return {
        id,
        title: `Product ${padded}`,
        slug: `product-${padded}`,
        description: `Description for product ${id}`,
        price: 100_000 + id * 1000,
        price_after_discount: null,
        quantity: 1_000_000,
        sold: 0,
        colors: ["black", "white"],
        category_id: 1,
        category: { id: 1, name: "Category 01", slug: "category-01" },
        image_cover_url: `http://localhost:9000/ecommerce/products/${id}/cover.webp`,
        images: [],
        ratings_average: null,
        ratings_quantity: 0,
        active: true,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      };
    },
  );

  private readonly ordersByKey = new Map<
    string,
    { hash: string; response: PublicCheckoutOrder }
  >();
  private nextOrderId = 1;

  async listProducts(query: ProductListQuery): Promise<ProductListResult> {
    const filtered = this.products.filter(
      (p) =>
        p.active &&
        (query.categoryId === undefined || p.category_id === query.categoryId),
    );
    const offset = (query.page - 1) * query.limit;
    const data = filtered.slice(offset, offset + query.limit);
    return {
      data,
      meta: {
        page: query.page,
        limit: query.limit,
        total: filtered.length,
        total_pages:
          filtered.length === 0 ? 0 : Math.ceil(filtered.length / query.limit),
      },
    };
  }

  async createOrder(input: CheckoutInput): Promise<PublicCheckoutOrder> {
    const key = `${input.userId}:${input.idempotencyKey}`;
    const existing = this.ordersByKey.get(key);
    if (existing) {
      if (existing.hash !== input.idempotencyPayloadHash) {
        throw new BenchmarkAppError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "Idempotency conflict",
        );
      }
      return existing.response;
    }

    let subtotal = 0;
    for (const item of input.items) {
      const product = this.products.find((p) => p.id === item.product_id);
      if (!product?.active) {
        throw new BenchmarkAppError(404, "NOT_FOUND", "Product not found");
      }
      if (item.quantity > product.quantity) {
        throw new BenchmarkAppError(
          409,
          "INSUFFICIENT_STOCK",
          "Insufficient stock",
        );
      }
      product.quantity -= item.quantity;
      product.sold += item.quantity;
      subtotal +=
        (product.price_after_discount ?? product.price) * item.quantity;
    }

    const id = this.nextOrderId++;
    const tax = Math.round(subtotal * 0.02);
    const total = subtotal + tax + input.shippingFlatIdr;
    const sessionId = `cs_mock_${id}_unit`;

    const response: PublicCheckoutOrder = {
      id,
      status: "pending",
      payment_status: "pending",
      subtotal,
      discount: 0,
      tax,
      shipping_price: input.shippingFlatIdr,
      total,
      payment: {
        provider: "mock",
        session_id: sessionId,
        checkout_url: `http://localhost:3001/checkout/mock?session_id=${sessionId}&order_id=${id}`,
      },
    };

    this.ordersByKey.set(key, {
      hash: input.idempotencyPayloadHash,
      response,
    });
    return response;
  }

  async close(): Promise<void> {}
}

describe("api-elysia-raw Track A benchmark app", () => {
  const serversToStop: Array<() => Promise<unknown>> = [];

  afterAll(async () => {
    for (const stop of serversToStop) {
      await stop();
    }
  });

  it("refuses startup when NODE_ENV=production and BENCHMARK_MODE=true", () => {
    expect(() =>
      loadRawBenchmarkConfig({
        NODE_ENV: "production",
        BENCHMARK_MODE: "true",
      }),
    ).toThrow("BENCHMARK_MODE=true is forbidden");
  });

  it("rejects X-Benchmark-User when BENCHMARK_MODE=false", async () => {
    const config = loadRawBenchmarkConfig({
      NODE_ENV: "development",
      BENCHMARK_MODE: "false",
      PORT: "3000",
    });
    const app = createRawBenchmarkApp({
      config,
      store: new InMemoryBenchmarkStore(),
    });
    app.listen(0);
    serversToStop.push(() => app.stop());
    const port = app.server?.port;
    const result = await runLiveHttpContractSuite(`http://127.0.0.1:${port}`, {
      expectRejectBenchmarkHeader: true,
    });
    expect(result.orderId).toBe(0);
  });

  it("passes full Track A HTTP shared contract suite when BENCHMARK_MODE=true", async () => {
    const config = loadRawBenchmarkConfig({
      NODE_ENV: "benchmark",
      BENCHMARK_MODE: "true",
      PORT: "3000",
    });
    const app = createRawBenchmarkApp({
      config,
      store: new InMemoryBenchmarkStore(),
    });
    app.listen(0);
    serversToStop.push(() => app.stop());
    const port = app.server?.port;
    const result = await runLiveHttpContractSuite(`http://127.0.0.1:${port}`);
    expect(result.orderId).toBeGreaterThan(0);
  });
});
