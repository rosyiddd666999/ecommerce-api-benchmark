import { type Treaty, treaty } from "@elysiajs/eden";
import type { App } from "../../src/app";

/**
 * Create a type-safe in-process Eden Treaty client targeting an Elysia App instance.
 */
export function createTestClient(app: App, config?: Treaty.Config) {
  return treaty<App>(app, config);
}

/**
 * Create a type-safe Eden Treaty client targeting a bound HTTP server URL.
 */
export function createRemoteTestClient(
  baseUrl: string,
  config?: Treaty.Config,
) {
  return treaty<App>(baseUrl, config);
}

export function bearerAuthHeader(accessToken: string): Record<string, string> {
  return {
    authorization: `Bearer ${accessToken}`,
  };
}

export type TestApiClient = ReturnType<typeof createTestClient>;
