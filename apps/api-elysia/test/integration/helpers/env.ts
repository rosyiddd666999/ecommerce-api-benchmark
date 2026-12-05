import { loadConfig } from "../../../src/config/env";

const DEFAULT_TEST_DB_URL = "mysql://app:app@127.0.0.1:3306/ecommerce_test";

/**
 * Ensure integration tests never run against development or production databases.
 */
export function assertSafeTestDatabaseUrl(databaseUrl: string): string {
  let dbName = "";
  try {
    dbName = new URL(databaseUrl).pathname.replace(/^\//, "");
  } catch {
    throw new Error("Invalid integration test DATABASE_URL.");
  }

  const isAllowed =
    dbName === "app_test" ||
    dbName === "ecommerce_test" ||
    dbName.endsWith("_test");

  if (!isAllowed) {
    throw new Error(
      `Refusing to run integration tests against non-test database '${dbName}'. Use ecommerce_test or app_test.`,
    );
  }

  return databaseUrl;
}

export function resolveTestDatabaseUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const url = env.TEST_DATABASE_URL ?? env.DATABASE_URL ?? DEFAULT_TEST_DB_URL;
  return assertSafeTestDatabaseUrl(url);
}

export function loadIntegrationConfig(
  overrides: Record<string, string | undefined> = {},
) {
  const databaseUrl = resolveTestDatabaseUrl({
    ...process.env,
    ...overrides,
  });

  return loadConfig({
    NODE_ENV: "test",
    REDIS_URL: "redis://127.0.0.1:6379",
    S3_ENDPOINT: "http://127.0.0.1:9000",
    S3_BUCKET: "ecommerce",
    S3_ACCESS_KEY: "minioadmin",
    S3_SECRET_KEY: "minioadmin",
    JWT_ACCESS_SECRET: "ci-test-access-secret",
    JWT_REFRESH_SECRET: "ci-test-refresh-secret",
    ...process.env,
    ...overrides,
    DATABASE_URL: databaseUrl,
  });
}
