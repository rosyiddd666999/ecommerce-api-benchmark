import { runLiveHttpContractSuite } from "./contract-runner";

const targetUrl = process.argv[2] ?? process.env.BENCH_TARGET_URL;
if (!targetUrl) {
  console.error("Usage: bun run verify-target.ts <base-url>");
  process.exit(1);
}

const expectRejectBypass = process.env.BENCH_EXPECT_REJECT_BYPASS === "true";

const result = await runLiveHttpContractSuite(targetUrl, {
  expectRejectBenchmarkHeader: expectRejectBypass,
});

console.log(
  JSON.stringify({
    status: "pass",
    targetUrl,
    ...result,
  }),
);
