import { createApp } from "./app";
import { ConfigValidationError, loadConfig } from "./config/env";
import { createReadinessResources } from "./health/readiness";

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (error) {
  if (error instanceof ConfigValidationError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}

const { probes, close } = createReadinessResources(config);
const app = createApp({
  allowedOrigins: config.allowedOrigins,
  trustProxy: config.trustProxy,
  readinessProbes: probes,
}).listen(config.port);

const shutdown = async () => {
  await app.stop();
  await close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

console.log(
  `API (${config.nodeEnv}) listening on http://localhost:${app.server?.port ?? config.port}`,
);
