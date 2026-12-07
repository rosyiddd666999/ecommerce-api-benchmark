import { createWorkerRuntime } from "./async/worker-runtime";
import { ConfigValidationError, loadConfig } from "./config/env";
import {
  createGracefulShutdownCoordinator,
  registerProcessShutdownSignals,
} from "./lifecycle/shutdown";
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

const shutdownCoordinator = createGracefulShutdownCoordinator({
  logger,
  processName: "worker",
  steps: [
    {
      name: "worker-runtime",
      run: () => runtime.stop(),
    },
  ],
  onComplete: (result) => {
    process.exit(result.timedOut ? 1 : 0);
  },
});

registerProcessShutdownSignals(shutdownCoordinator);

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
