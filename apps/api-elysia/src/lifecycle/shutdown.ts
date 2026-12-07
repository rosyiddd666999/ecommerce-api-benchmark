import type { AppLogger } from "../logging/logger";
import { sanitizeErrorForLog } from "../logging/logger";

export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 25_000;

export interface ShutdownStep {
  name: string;
  run: () => Promise<unknown> | unknown;
}

export interface ShutdownResult {
  signal: string;
  timedOut: boolean;
  failedSteps: string[];
  durationMs: number;
}

export interface GracefulShutdownOptions {
  logger: AppLogger;
  processName: string;
  steps: ShutdownStep[];
  timeoutMs?: number;
  onComplete?: (result: ShutdownResult) => void;
}

export interface GracefulShutdownCoordinator {
  shutdown(signal: string): Promise<ShutdownResult>;
  isShuttingDown(): boolean;
}

/**
 * Create a single-flight, timeout-bounded graceful shutdown coordinator for long-running processes.
 */
export function createGracefulShutdownCoordinator(
  options: GracefulShutdownOptions,
): GracefulShutdownCoordinator {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  let inFlight: Promise<ShutdownResult> | null = null;

  const runSteps = async (signal: string): Promise<ShutdownResult> => {
    const startedAt = Date.now();
    const failedSteps: string[] = [];

    options.logger.info(
      { process: options.processName, signal, timeout_ms: timeoutMs },
      "Graceful shutdown initiated",
    );

    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;

    const cleanupWork = (async () => {
      for (const step of options.steps) {
        try {
          await step.run();
        } catch (error) {
          failedSteps.push(step.name);
          options.logger.error(
            {
              process: options.processName,
              signal,
              step: step.name,
              err: sanitizeErrorForLog(error),
            },
            "Shutdown step failed; continuing remaining cleanup",
          );
        }
      }
    })();

    const timeoutGuard = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve();
      }, timeoutMs);
      timer.unref?.();
    });

    await Promise.race([cleanupWork, timeoutGuard]);

    if (timer !== undefined) {
      clearTimeout(timer);
    }

    const result: ShutdownResult = {
      signal,
      timedOut,
      failedSteps,
      durationMs: Date.now() - startedAt,
    };

    if (timedOut) {
      options.logger.warn(
        {
          process: options.processName,
          signal,
          duration_ms: result.durationMs,
        },
        "Graceful shutdown timed out",
      );
    } else {
      options.logger.info(
        {
          process: options.processName,
          signal,
          timed_out: false,
          failed_steps: failedSteps,
          duration_ms: result.durationMs,
        },
        "Graceful shutdown completed",
      );
    }

    options.onComplete?.(result);
    return result;
  };

  return {
    shutdown(signal: string): Promise<ShutdownResult> {
      if (inFlight) {
        return inFlight;
      }
      inFlight = runSteps(signal);
      return inFlight;
    },

    isShuttingDown(): boolean {
      return inFlight !== null;
    },
  };
}

/**
 * Attach SIGINT and SIGTERM handlers invoking the graceful shutdown coordinator.
 */
export function registerProcessShutdownSignals(
  coordinator: GracefulShutdownCoordinator,
  target: Pick<NodeJS.Process, "on" | "off"> = process,
): () => void {
  const onSigInt = () => {
    void coordinator.shutdown("SIGINT");
  };
  const onSigTerm = () => {
    void coordinator.shutdown("SIGTERM");
  };

  target.on("SIGINT", onSigInt);
  target.on("SIGTERM", onSigTerm);

  return () => {
    target.off("SIGINT", onSigInt);
    target.off("SIGTERM", onSigTerm);
  };
}
