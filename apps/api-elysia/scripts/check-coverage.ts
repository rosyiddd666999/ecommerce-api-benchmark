import { readFileSync } from "node:fs";

export const DEFAULT_SERVICE_COVERAGE_THRESHOLD = 80;

export const SERVICE_LAYER_PREFIXES = [
  "src/async/",
  "src/auth/",
  "src/cache/",
  "src/catalog/",
  "src/commerce/",
  "src/lifecycle/",
  "src/media/",
  "src/metrics/",
  "src/rate-limit/",
  "src/users/",
] as const;

export interface FileCoverageSummary {
  file: string;
  linesFound: number;
  linesHit: number;
  linePct: number;
}

export interface ServiceCoverageSummary {
  threshold: number;
  linesFound: number;
  linesHit: number;
  linePct: number;
  passed: boolean;
  files: FileCoverageSummary[];
}

/**
 * Normalize an LCOV SF path to repo-app relative POSIX path (`src/...`).
 */
export function normalizeLcovSourcePath(rawPath: string): string {
  const posix = rawPath.trim().replaceAll("\\", "/").replace(/^\.\//, "");
  const marker = "/apps/api-elysia/";
  const idx = posix.indexOf(marker);
  if (idx >= 0) {
    return posix.slice(idx + marker.length);
  }
  return posix;
}

export function isServiceLayerFile(normalizedPath: string): boolean {
  return SERVICE_LAYER_PREFIXES.some((prefix) =>
    normalizedPath.startsWith(prefix),
  );
}

/**
 * Merge multiple LCOV report contents by keeping maximum hit counts per source file & line.
 */
export function parseAndMergeLcov(
  lcovContents: readonly string[],
): Map<string, Map<number, number>> {
  const merged = new Map<string, Map<number, number>>();

  for (const content of lcovContents) {
    let currentFile: string | null = null;
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith("SF:")) {
        currentFile = normalizeLcovSourcePath(line.slice(3));
        if (!merged.has(currentFile)) {
          merged.set(currentFile, new Map());
        }
        continue;
      }

      if (line === "end_of_record") {
        currentFile = null;
        continue;
      }

      if (currentFile && line.startsWith("DA:")) {
        const parts = line.slice(3).split(",");
        const lineNum = Number(parts[0]);
        const hits = Number(parts[1]);
        if (Number.isInteger(lineNum) && Number.isFinite(hits)) {
          const lineMap = merged.get(currentFile);
          if (lineMap) {
            const prev = lineMap.get(lineNum) ?? 0;
            lineMap.set(lineNum, Math.max(prev, hits));
          }
        }
      }
    }
  }

  return merged;
}

/**
 * Compute aggregate line coverage across all matched service-layer source files.
 */
export function summarizeServiceCoverage(
  mergedCoverage: Map<string, Map<number, number>>,
  threshold = DEFAULT_SERVICE_COVERAGE_THRESHOLD,
): ServiceCoverageSummary {
  const files: FileCoverageSummary[] = [];
  let linesFound = 0;
  let linesHit = 0;

  for (const [file, lineMap] of mergedCoverage.entries()) {
    if (!isServiceLayerFile(file)) {
      continue;
    }

    let fileFound = 0;
    let fileHit = 0;
    for (const hits of lineMap.values()) {
      fileFound++;
      if (hits > 0) {
        fileHit++;
      }
    }

    linesFound += fileFound;
    linesHit += fileHit;
    const linePct =
      fileFound === 0 ? 100 : Math.round((fileHit / fileFound) * 10_000) / 100;

    files.push({
      file,
      linesFound: fileFound,
      linesHit: fileHit,
      linePct,
    });
  }

  files.sort((a, b) => a.linePct - b.linePct || a.file.localeCompare(b.file));

  const linePct =
    linesFound === 0 ? 0 : Math.round((linesHit / linesFound) * 10_000) / 100;

  return {
    threshold,
    linesFound,
    linesHit,
    linePct,
    passed: linesFound > 0 && linePct >= threshold,
    files,
  };
}

function parseCliArgs(argv: readonly string[]): {
  threshold: number;
  paths: string[];
} {
  let threshold = DEFAULT_SERVICE_COVERAGE_THRESHOLD;
  const paths: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--threshold" && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
        throw new Error(`Invalid coverage threshold: ${argv[i + 1]}`);
      }
      threshold = parsed;
      i++;
      continue;
    }
    if (arg) {
      paths.push(arg);
    }
  }

  return { threshold, paths };
}

if (import.meta.main) {
  const { threshold, paths } = parseCliArgs(process.argv.slice(2));
  if (paths.length === 0) {
    console.error(
      "Usage: bun run scripts/check-coverage.ts [--threshold 80] <lcov.info...>",
    );
    process.exit(1);
  }

  const contents = paths.map((filePath) => readFileSync(filePath, "utf8"));
  const merged = parseAndMergeLcov(contents);
  const summary = summarizeServiceCoverage(merged, threshold);

  console.log(
    `\nService-layer coverage (${summary.files.length} files): ${summary.linesHit}/${summary.linesFound} lines (${summary.linePct.toFixed(2)}%) — threshold: ${summary.threshold.toFixed(2)}%`,
  );

  for (const file of summary.files) {
    console.log(
      `  ${file.linePct.toFixed(2).padStart(6)}% (${file.linesHit}/${file.linesFound}) ${file.file}`,
    );
  }

  if (!summary.passed) {
    console.error(
      `\nFAIL: Service-layer line coverage ${summary.linePct.toFixed(2)}% is below ${summary.threshold.toFixed(2)}%.`,
    );
    process.exit(1);
  }

  console.log("\nPASS: Service-layer line coverage satisfies threshold.");
}
