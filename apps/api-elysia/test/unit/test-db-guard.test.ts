import { describe, expect, it } from "bun:test";
import {
  assertSafeTestDatabaseUrl,
  resolveTestDatabaseUrl,
} from "../integration/helpers/env";

describe("Integration test DB guard", () => {
  it("allows ecommerce_test, app_test, and *_test databases", () => {
    expect(
      assertSafeTestDatabaseUrl(
        "mysql://app:app@127.0.0.1:3306/ecommerce_test",
      ),
    ).toContain("ecommerce_test");
    expect(
      assertSafeTestDatabaseUrl("mysql://root:root@127.0.0.1:3306/app_test"),
    ).toContain("app_test");
    expect(
      assertSafeTestDatabaseUrl("mysql://app:app@127.0.0.1:3306/ci_smoke_test"),
    ).toContain("ci_smoke_test");
  });

  it("rejects development and production database names", () => {
    expect(() =>
      assertSafeTestDatabaseUrl("mysql://app:app@127.0.0.1:3306/ecommerce"),
    ).toThrow("Refusing to run integration tests");
    expect(() =>
      assertSafeTestDatabaseUrl("mysql://app:app@mysql:3306/niche_ecommerce"),
    ).toThrow("Refusing to run integration tests");
  });

  it("prefers TEST_DATABASE_URL over DATABASE_URL", () => {
    const resolved = resolveTestDatabaseUrl({
      DATABASE_URL: "mysql://app:app@127.0.0.1:3306/ecommerce",
      TEST_DATABASE_URL: "mysql://app:app@127.0.0.1:3306/ecommerce_test",
    });
    expect(resolved).toBe("mysql://app:app@127.0.0.1:3306/ecommerce_test");
  });
});
