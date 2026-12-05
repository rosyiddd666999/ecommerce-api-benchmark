import { Elysia } from "elysia";

const APP_VERSION = "0.1.0";

/**
 * Create the Elysia application instance without binding a network port.
 */
export function createApp() {
  return new Elysia({ name: "niche-ecommerce-api" }).get("/health", () => ({
    status: "ok",
    uptime_seconds: Math.floor(process.uptime()),
    version: APP_VERSION,
  }));
}

export type App = ReturnType<typeof createApp>;
