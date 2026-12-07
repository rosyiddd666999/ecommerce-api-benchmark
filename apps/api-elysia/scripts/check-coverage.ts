import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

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

export interface DomainCoverageSummary {
  domain: string;
  fileCount: number;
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

/**
 * Aggregate service-layer file coverage into domain module buckets.
 */
export function summarizeDomainCoverage(
  summary: ServiceCoverageSummary,
): DomainCoverageSummary[] {
  const buckets = new Map<
    string,
    { fileCount: number; linesFound: number; linesHit: number }
  >();

  for (const file of summary.files) {
    const parts = file.file.split("/");
    const domain = parts[1] ?? "other";
    const current = buckets.get(domain) ?? {
      fileCount: 0,
      linesFound: 0,
      linesHit: 0,
    };
    current.fileCount += 1;
    current.linesFound += file.linesFound;
    current.linesHit += file.linesHit;
    buckets.set(domain, current);
  }

  const domains: DomainCoverageSummary[] = [];
  for (const [domain, stats] of buckets.entries()) {
    const linePct =
      stats.linesFound === 0
        ? 100
        : Math.round((stats.linesHit / stats.linesFound) * 10_000) / 100;
    domains.push({
      domain,
      fileCount: stats.fileCount,
      linesFound: stats.linesFound,
      linesHit: stats.linesHit,
      linePct,
    });
  }

  domains.sort(
    (a, b) => b.linePct - a.linePct || a.domain.localeCompare(b.domain),
  );
  return domains;
}

/**
 * Serialize merged line coverage records back into standard LCOV format (for genhtml / IDEs).
 */
export function serializeMergedLcov(
  mergedCoverage: Map<string, Map<number, number>>,
): string {
  const lines: string[] = [];
  const sortedFiles = Array.from(mergedCoverage.keys()).sort();

  for (const file of sortedFiles) {
    const lineMap = mergedCoverage.get(file);
    if (!lineMap) {
      continue;
    }

    const sortedLineNums = Array.from(lineMap.keys()).sort((a, b) => a - b);
    let lf = 0;
    let lh = 0;

    lines.push("TN:");
    lines.push(`SF:${file}`);
    for (const lineNum of sortedLineNums) {
      const hits = lineMap.get(lineNum) ?? 0;
      lf += 1;
      if (hits > 0) {
        lh += 1;
      }
      lines.push(`DA:${lineNum},${hits}`);
    }
    lines.push(`LF:${lf}`);
    lines.push(`LH:${lh}`);
    lines.push("end_of_record");
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Render a clean SVG horizontal bar chart summarizing service-layer LCOV coverage per domain.
 */
export function renderCoverageSvgChart(
  summary: ServiceCoverageSummary,
  domains: readonly DomainCoverageSummary[],
): string {
  const width = 760;
  const headerHeight = 68;
  const rowHeight = 32;
  const footerHeight = 32;
  const height = headerHeight + domains.length * rowHeight + footerHeight;

  const chartLeft = 135;
  const chartWidth = 420;
  const thresholdX = chartLeft + (chartWidth * summary.threshold) / 100;
  const statusColor = summary.passed ? "#16a34a" : "#dc2626";
  const statusLabel = summary.passed ? "PASS" : "FAIL";

  const rowsSvg = domains
    .map((item, idx) => {
      const y = headerHeight + idx * rowHeight;
      const barWidth = Math.max(
        2,
        Math.round(((chartWidth * item.linePct) / 100) * 10) / 10,
      );
      const barColor =
        item.linePct >= 90
          ? "#16a34a"
          : item.linePct >= summary.threshold
            ? "#2563eb"
            : "#d97706";

      return `  <g transform="translate(0, ${y})">
    <text x="16" y="20" fill="#e2e8f0" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13" font-weight="600">${item.domain}</text>
    <rect x="${chartLeft}" y="6" width="${chartWidth}" height="18" rx="4" fill="#1e293b"/>
    <rect x="${chartLeft}" y="6" width="${barWidth}" height="18" rx="4" fill="${barColor}"/>
    <text x="${chartLeft + chartWidth + 14}" y="19" fill="#f8fafc" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" font-weight="700">${item.linePct.toFixed(2)}%</text>
    <text x="${chartLeft + chartWidth + 74}" y="19" fill="#94a3b8" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11">(${item.linesHit}/${item.linesFound}, ${item.fileCount}f)</text>
  </g>`;
    })
    .join("\n");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Service-layer LCOV coverage ${summary.linePct.toFixed(2)}%">
  <rect width="${width}" height="${height}" rx="10" fill="#0f172a"/>
  <text x="16" y="28" fill="#f8fafc" font-family="ui-sans-serif, system-ui, sans-serif" font-size="16" font-weight="700">Service-Layer LCOV Line Coverage (Unit + Integration)</text>
  <text x="16" y="48" fill="#94a3b8" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12">Total: ${summary.linesHit.toLocaleString("en-US")} / ${summary.linesFound.toLocaleString("en-US")} lines across ${summary.files.length} files · Threshold: ${summary.threshold.toFixed(0)}%</text>
  <rect x="${width - 148}" y="14" width="132" height="32" rx="6" fill="${statusColor}"/>
  <text x="${width - 82}" y="35" text-anchor="middle" fill="#ffffff" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="700">${statusLabel} · ${summary.linePct.toFixed(2)}%</text>
${rowsSvg}
  <line x1="${thresholdX}" y1="${headerHeight - 4}" x2="${thresholdX}" y2="${height - footerHeight + 4}" stroke="#f59e0b" stroke-width="1.5" stroke-dasharray="4 3"/>
  <text x="${thresholdX}" y="${height - 10}" text-anchor="middle" fill="#fbbf24" font-family="ui-sans-serif, system-ui, sans-serif" font-size="11" font-weight="600">${summary.threshold.toFixed(0)}% Gate</text>
</svg>
`;
}

/**
 * Render a GitHub Markdown + Mermaid xychart-beta summary report for Job Summaries or docs.
 */
export function renderCoverageMarkdownReport(
  summary: ServiceCoverageSummary,
  domains: readonly DomainCoverageSummary[],
): string {
  const statusBadge = summary.passed ? "PASS" : "FAIL";
  const labels = domains.map((d) => `"${d.domain}"`).join(", ");
  const values = domains.map((d) => d.linePct.toFixed(2)).join(", ");

  const domainRows = domains
    .map(
      (d) =>
        `| \`src/${d.domain}/\` | ${d.fileCount} | ${d.linesHit.toLocaleString("en-US")} / ${d.linesFound.toLocaleString("en-US")} | **${d.linePct.toFixed(2)}%** |`,
    )
    .join("\n");

  const fileRows = summary.files
    .map(
      (f) =>
        `| \`${f.file}\` | ${f.linesHit.toLocaleString("en-US")} / ${f.linesFound.toLocaleString("en-US")} | ${f.linePct.toFixed(2)}% |`,
    )
    .join("\n");

  return `## Service-Layer LCOV Coverage (${statusBadge}: ${summary.linePct.toFixed(2)}%)

- **Merged Scope (Unit + Integration):** \`${summary.linesHit.toLocaleString("en-US")} / ${summary.linesFound.toLocaleString("en-US")}\` lines across **${summary.files.length}** service-layer files
- **Threshold Gate:** \`${summary.threshold.toFixed(2)}%\`

\`\`\`mermaid
xychart-beta
  title "Service-Layer Line Coverage (%) by Module"
  x-axis [${labels}]
  y-axis "Line Coverage (%)" 0 --> 100
  bar [${values}]
\`\`\`

### Coverage by Domain Module

| Module | Files | Lines Hit / Total | Coverage |
| --- | ---: | ---: | ---: |
${domainRows}

<details>
<summary>Per-File LCOV Breakdown (${summary.files.length} Service-Layer Files)</summary>

| File | Lines Hit / Total | Line Coverage |
| --- | ---: | ---: |
${fileRows}

</details>
`;
}

interface CliOptions {
  threshold: number;
  paths: string[];
  writeMergedLcov?: string;
  writeSvg?: string;
  writeSummary?: string;
  appendSummary?: string;
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  let threshold = DEFAULT_SERVICE_COVERAGE_THRESHOLD;
  const paths: string[] = [];
  let writeMergedLcov: string | undefined;
  let writeSvg: string | undefined;
  let writeSummary: string | undefined;
  let appendSummary: string | undefined;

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
    if (arg === "--write-merged-lcov" && argv[i + 1]) {
      writeMergedLcov = argv[i + 1];
      i++;
      continue;
    }
    if (arg === "--write-svg" && argv[i + 1]) {
      writeSvg = argv[i + 1];
      i++;
      continue;
    }
    if (arg === "--write-summary" && argv[i + 1]) {
      writeSummary = argv[i + 1];
      i++;
      continue;
    }
    if (arg === "--append-summary" && argv[i + 1]) {
      appendSummary = argv[i + 1];
      i++;
      continue;
    }
    if (arg) {
      paths.push(arg);
    }
  }

  return {
    threshold,
    paths,
    writeMergedLcov,
    writeSvg,
    writeSummary,
    appendSummary,
  };
}

function ensureAndWriteFile(
  filePath: string,
  content: string,
  append = false,
): void {
  mkdirSync(dirname(filePath), { recursive: true });
  if (append) {
    appendFileSync(filePath, content, "utf8");
  } else {
    writeFileSync(filePath, content, "utf8");
  }
}

if (import.meta.main) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.paths.length === 0) {
    console.error(
      "Usage: bun run scripts/check-coverage.ts [--threshold 80] [--write-merged-lcov <path>] [--write-svg <path>] [--write-summary <path>] [--append-summary <path>] <lcov.info...>",
    );
    process.exit(1);
  }

  const contents = opts.paths.map((filePath) => readFileSync(filePath, "utf8"));
  const merged = parseAndMergeLcov(contents);
  const summary = summarizeServiceCoverage(merged, opts.threshold);
  const domains = summarizeDomainCoverage(summary);

  if (opts.writeMergedLcov) {
    ensureAndWriteFile(opts.writeMergedLcov, serializeMergedLcov(merged));
  }
  if (opts.writeSvg) {
    ensureAndWriteFile(opts.writeSvg, renderCoverageSvgChart(summary, domains));
  }
  if (opts.writeSummary) {
    ensureAndWriteFile(
      opts.writeSummary,
      renderCoverageMarkdownReport(summary, domains),
    );
  }
  if (opts.appendSummary) {
    ensureAndWriteFile(
      opts.appendSummary,
      renderCoverageMarkdownReport(summary, domains),
      true,
    );
  }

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
