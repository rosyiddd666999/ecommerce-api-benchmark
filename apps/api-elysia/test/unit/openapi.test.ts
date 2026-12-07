import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";

interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string };
  components?: {
    securitySchemes?: Record<
      string,
      { type: string; scheme?: string; bearerFormat?: string }
    >;
  };
  paths: Record<
    string,
    Record<string, { security?: Array<Record<string, unknown>> }>
  >;
}

describe("OpenAPI spec and /docs UI", () => {
  it("exposes valid OpenAPI 3 JSON at GET /openapi.json covering all implemented M1/M2 routes", async () => {
    const app = createApp();
    const res = await app.handle(new Request("http://localhost/openapi.json"));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");

    const spec = (await res.json()) as OpenApiDocument;
    expect(spec.openapi).toMatch(/^3\./);
    expect(spec.info.title).toBe("Niche E-Commerce REST API");
    expect(spec.components?.securitySchemes?.bearerAuth).toEqual({
      type: "http",
      scheme: "bearer",
      bearerFormat: "JWT",
    });

    const paths = Object.keys(spec.paths);
    const normalizedPaths = new Set(
      paths.map((p) => (p.length > 1 ? p.replace(/\/+$/, "") : p)),
    );
    const getSpecByPath = (targetPath: string) =>
      spec.paths[targetPath] ??
      spec.paths[`${targetPath}/`] ??
      spec.paths[targetPath.replace(/\/+$/, "")];

    for (const expectedPath of [
      "/health",
      "/ready",
      "/api/v1",
      "/api/v1/auth/register",
      "/api/v1/auth/login",
      "/api/v1/auth/refresh",
      "/api/v1/auth/logout",
      "/api/v1/auth/me",
      "/api/v1/users/me",
      "/api/v1/categories",
      "/api/v1/categories/{id}",
      "/api/v1/products",
      "/api/v1/products/{id}",
      "/api/v1/products/{id}/images/presign",
      "/api/v1/products/{id}/images/confirm",
      "/api/v1/products/{id}/images",
      "/api/v1/cart",
      "/api/v1/cart/items",
      "/api/v1/cart/items/{id}",
      "/api/v1/coupons",
      "/api/v1/coupons/{id}",
      "/api/v1/coupons/validate",
      "/api/v1/orders",
      "/api/v1/orders/{id}",
      "/api/v1/orders/{id}/cancel",
      "/api/v1/orders/{id}/status",
      "/api/v1/webhooks/stripe",
      "/api/v1/products/{id}/reviews",
      "/api/v1/reviews/{id}",
    ]) {
      expect(normalizedPaths.has(expectedPath)).toBe(true);
    }

    expect(getSpecByPath("/api/v1/auth/me")?.get?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(getSpecByPath("/api/v1/auth/logout")?.post?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(getSpecByPath("/api/v1/users/me")?.patch?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(getSpecByPath("/api/v1/categories")?.post?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(getSpecByPath("/api/v1/products")?.post?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(
      getSpecByPath("/api/v1/products/{id}/images/presign")?.post?.security,
    ).toEqual([{ bearerAuth: [] }]);
    expect(getSpecByPath("/api/v1/cart")?.get?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(getSpecByPath("/api/v1/coupons/validate")?.post?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(getSpecByPath("/api/v1/orders")?.post?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(getSpecByPath("/api/v1/orders/{id}/cancel")?.post?.security).toEqual(
      [{ bearerAuth: [] }],
    );
    expect(
      getSpecByPath("/api/v1/orders/{id}/status")?.patch?.security,
    ).toEqual([{ bearerAuth: [] }]);
    expect(
      getSpecByPath("/api/v1/products/{id}/reviews")?.post?.security,
    ).toEqual([{ bearerAuth: [] }]);
    expect(getSpecByPath("/api/v1/reviews/{id}")?.patch?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(
      getSpecByPath("/api/v1/webhooks/stripe")?.post?.security,
    ).toBeUndefined();
    expect(getSpecByPath("/metrics")).toBeUndefined();
    expect(getSpecByPath("/api/v1/categories")?.get).toBeDefined();
    expect(getSpecByPath("/api/v1/products")?.get).toBeDefined();
    expect(getSpecByPath("/api/v1/orders")?.get).toBeDefined();
  });

  it("renders the OpenAPI documentation UI at GET /docs", async () => {
    const app = createApp();
    const res = await app.handle(new Request("http://localhost/docs"));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("openapi.json");
    expect(html).toContain("api-reference");
  });
});
