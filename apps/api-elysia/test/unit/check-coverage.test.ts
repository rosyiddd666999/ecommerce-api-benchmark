import { describe, expect, it } from "bun:test";
import {
  isServiceLayerFile,
  normalizeLcovSourcePath,
  parseAndMergeLcov,
  summarizeServiceCoverage,
} from "../../scripts/check-coverage";

describe("Service-layer LCOV coverage checker (unit)", () => {
  it("normalizes LCOV paths and merges hits across unit and integration reports", () => {
    expect(
      normalizeLcovSourcePath(
        "/home/runner/work/ecommerce/apps/api-elysia/src/commerce/order-repository.ts",
      ),
    ).toBe("src/commerce/order-repository.ts");
    expect(isServiceLayerFile("src/commerce/order-repository.ts")).toBe(true);
    expect(isServiceLayerFile("src/routes/orders.ts")).toBe(false);

    const unitLcov = [
      "SF:./src/auth/jwt.ts",
      "DA:1,1",
      "DA:2,0",
      "DA:3,0",
      "end_of_record",
      "SF:src/routes/auth.ts",
      "DA:1,0",
      "end_of_record",
    ].join("\n");

    const integrationLcov = [
      "SF:/tmp/apps/api-elysia/src/auth/jwt.ts",
      "DA:1,0",
      "DA:2,3",
      "DA:3,0",
      "end_of_record",
      "SF:src/commerce/order-stock.ts",
      "DA:10,2",
      "DA:11,2",
      "end_of_record",
    ].join("\n");

    const merged = parseAndMergeLcov([unitLcov, integrationLcov]);
    const passing = summarizeServiceCoverage(merged, 80);
    expect(passing.linesFound).toBe(5);
    expect(passing.linesHit).toBe(4);
    expect(passing.linePct).toBe(80);
    expect(passing.passed).toBe(true);

    const failing = summarizeServiceCoverage(merged, 85);
    expect(failing.passed).toBe(false);
  });
});
