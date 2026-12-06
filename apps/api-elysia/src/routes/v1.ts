import { Elysia } from "elysia";

const API_VERSION = "0.1.0";

export function createApiV1Plugin() {
  return new Elysia({ name: "api-v1", prefix: "/api/v1" }).get("/", () => ({
    data: {
      name: "niche-ecommerce-api",
      version: API_VERSION,
      status: "ok",
    },
  }));
}
