import { createRawBenchmarkApp } from "./app";
import { loadRawBenchmarkConfig } from "./config";
import { MySqlRawBenchmarkStore } from "./store";

const config = loadRawBenchmarkConfig();
const store = new MySqlRawBenchmarkStore(
  config.databaseUrl,
  config.databasePoolSize,
  config.s3PublicUrl,
  config.stripeSuccessBaseUrl,
);

const app = createRawBenchmarkApp({ config, store });

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) {
    return;
  }
  closing = true;
  await app.stop();
  await store.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

app.listen({
  port: config.port,
  hostname: "0.0.0.0",
});

console.log(
  `api-elysia-raw listening on 0.0.0.0:${config.port} (benchmarkMode=${config.benchmarkMode})`,
);
