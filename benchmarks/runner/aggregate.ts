import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  aggregateBenchmarkMeta,
  type BenchmarkMetaJson,
  renderResultsCsv,
  renderSummaryMarkdown,
  renderTrackASvgChart,
  renderTrackBSvgChart,
} from "./aggregate-lib";

function main(): void {
  const resultDir = process.argv[2] ?? "benchmarks/results/2026-12-08T045012Z";
  const absDir = resolve(resultDir);
  const metaPath = resolve(absDir, "meta.json");
  const rawMeta = JSON.parse(
    readFileSync(metaPath, "utf-8"),
  ) as BenchmarkMetaJson;

  const summary = aggregateBenchmarkMeta(rawMeta);
  writeFileSync(
    resolve(absDir, "summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  writeFileSync(resolve(absDir, "results.csv"), renderResultsCsv(summary));
  writeFileSync(resolve(absDir, "SUMMARY.md"), renderSummaryMarkdown(summary));
  writeFileSync(
    resolve("docs/assets/benchmark-track-a.svg"),
    renderTrackASvgChart(summary),
  );
  writeFileSync(
    resolve("docs/assets/benchmark-track-b.svg"),
    renderTrackBSvgChart(summary),
  );

  console.log(
    `[aggregate] Generated summary.json, results.csv, SUMMARY.md in ${resultDir} and SVG charts in docs/assets/`,
  );
}

main();
