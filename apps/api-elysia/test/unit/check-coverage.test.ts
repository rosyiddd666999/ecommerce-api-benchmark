import { describe, expect, it } from "bun:test";
import {
  isServiceLayerFile,
  normalizeLcovSourcePath,
  parseAndMergeLcov,
  renderCoverageMarkdownReport,
  renderCoverageSvgChart,
  serializeMergedLcov,
  summarizeDomainCoverage,
  summarizeServiceCoverage,
} from "../../scripts/check-coverage";

describe("Service-layer LCOV coverage checker & visualizers (unit)", () => {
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

    const domains = summarizeDomainCoverage(passing);
    expect(domains).toEqual([
      {
        domain: "commerce",
        fileCount: 1,
        linesFound: 2,
        linesHit: 2,
        linePct: 100,
      },
      {
        domain: "auth",
        fileCount: 1,
        linesFound: 3,
        linesHit: 2,
        linePct: 66.67,
      },
    ]);

    const serialized = serializeMergedLcov(merged);
    expect(serialized).toContain("SF:src/auth/jwt.ts");
    expect(serialized).toContain("DA:2,3");
    expect(serialized).toContain("LF:3\nLH:2\nend_of_record");

    const svg = renderCoverageSvgChart(passing, domains);
    expect(svg).toContain("<svg");
    expect(svg).toContain("PASS · 80.00%");
    expect(svg).toContain("80% Gate");

    const md = renderCoverageMarkdownReport(passing, domains);
    expect(md).toContain("xychart-beta");
    expect(md).toContain("`src/commerce/`");
    expect(md).toContain("`src/auth/jwt.ts`");
  });
});
