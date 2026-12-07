import { describe, expect, it } from "bun:test";
import {
  createGracefulShutdownCoordinator,
  registerProcessShutdownSignals,
} from "../../src/lifecycle/shutdown";
import { createLogger } from "../../src/logging/logger";

describe("Graceful shutdown coordinator (unit)", () => {
  it("runs cleanup steps sequentially with single-flight protection and tolerates step errors", async () => {
    const executed: string[] = [];
    const completions: number[] = [];

    const coordinator = createGracefulShutdownCoordinator({
      logger: createLogger({ enabled: false }),
      processName: "test-unit",
      timeoutMs: 2_000,
      steps: [
        {
          name: "step-1",
          run: async () => {
            await new Promise((r) => setTimeout(r, 15));
            executed.push("step-1");
          },
        },
        {
          name: "step-2-failing",
          run: async () => {
            executed.push("step-2-failing");
            throw new Error("boom");
          },
        },
        {
          name: "step-3",
          run: () => {
            executed.push("step-3");
          },
        },
      ],
      onComplete: (res) => {
        completions.push(res.timedOut ? 1 : 0);
      },
    });

    const [first, second] = await Promise.all([
      coordinator.shutdown("SIGTERM"),
      coordinator.shutdown("SIGINT"),
    ]);

    expect(coordinator.isShuttingDown()).toBe(true);
    expect(executed).toEqual(["step-1", "step-2-failing", "step-3"]);
    expect(first).toBe(second);
    expect(first.signal).toBe("SIGTERM");
    expect(first.timedOut).toBe(false);
    expect(first.failedSteps).toEqual(["step-2-failing"]);
    expect(completions).toEqual([0]);
  });

  it("enforces bounded shutdown timeout when a cleanup step hangs", async () => {
    const coordinator = createGracefulShutdownCoordinator({
      logger: createLogger({ enabled: false }),
      processName: "test-timeout",
      timeoutMs: 40,
      steps: [
        {
          name: "hung-step",
          run: () => new Promise(() => {}),
        },
      ],
    });

    const result = await coordinator.shutdown("SIGTERM");
    expect(result.timedOut).toBe(true);
    expect(result.durationMs).toBeGreaterThanOrEqual(30);
  });

  it("registers and unregisters process signal handlers cleanly", () => {
    const handlers = new Map<string, () => void>();
    const fakeProc = {
      on(event: string, listener: () => void) {
        handlers.set(event, listener);
        return fakeProc;
      },
      off(event: string, _listener: () => void) {
        handlers.delete(event);
        return fakeProc;
      },
    };

    const coordinator = createGracefulShutdownCoordinator({
      logger: createLogger({ enabled: false }),
      processName: "signal-test",
      steps: [],
    });

    const detach = registerProcessShutdownSignals(
      coordinator,
      fakeProc as unknown as Pick<NodeJS.Process, "on" | "off">,
    );
    expect(handlers.has("SIGINT")).toBe(true);
    expect(handlers.has("SIGTERM")).toBe(true);

    detach();
    expect(handlers.has("SIGINT")).toBe(false);
    expect(handlers.has("SIGTERM")).toBe(false);
  });
});
