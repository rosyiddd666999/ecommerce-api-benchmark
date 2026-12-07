import { createWorkerRuntime } from "./async/worker-runtime";
import { ConfigValidationError, loadConfig } from "./config/env";
import { createLogger, sanitizeErrorForLog } from "./logging/logger";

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

const logger = createLogger({ level: config.logLevel });
const runtime = createWorkerRuntime({
  config,
  logger,
});

const shutdown = async (signal: string) => {
  logger.info({ signal }, "Worker process shutting down");
  await runtime.stop();
  process.exit(0);
};

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

try {
  await runtime.start();
} catch (error) {
  logger.fatal(
    { err: sanitizeErrorForLog(error) },
    "Worker failed during startup",
  );
  await runtime.stop();
  process.exit(1);
}
