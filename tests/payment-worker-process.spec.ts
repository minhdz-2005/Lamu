import { EventEmitter } from "node:events";
import { runCheckoutWorkerProcess } from "../services/payment-service/src/messaging/worker-process";

type Outcome = "stopped" | "transport" | "cleanup-failed";
function harness(stopFails = false) {
  let finish!: (outcome: Outcome) => void;
  const completion = new Promise<Outcome>((resolve) => {
    finish = resolve;
  });
  const worker = {
    completion,
    stop: jest.fn(async () => {
      finish(stopFails ? "cleanup-failed" : "stopped");
      if (stopFails) throw new Error("postgresql://secret@private/db");
    }),
  };
  const signals = new EventEmitter();
  const io = { stdout: [] as string[], stderr: [] as string[], exitCode: 0 };
  const run = runCheckoutWorkerProcess({
    start: async () => worker,
    signals,
    stdout: (text) => io.stdout.push(text),
    stderr: (text) => io.stderr.push(text),
    fail: () => {
      io.exitCode = 1;
    },
  });
  return { run, worker, signals, io, finish };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
// PAY-18: each write is exactly one JSON log line.
const lines = (writes: string[]) =>
  writes.map((text) => {
    expect(text.endsWith("\n")).toBe(true);
    expect(text.slice(0, -1)).not.toContain("\n");
    const { time, ...rest } = JSON.parse(text);
    expect(time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    return rest;
  });

describe("PAY-05 checkout worker process lifecycle", () => {
  it.each(["SIGTERM", "SIGINT"])(
    "drains on %s and exits cleanly",
    async (signal) => {
      const test = harness();
      await tick();
      expect(lines(test.io.stdout)).toEqual([
        {
          level: "info",
          service: "payment-worker",
          event: "worker_ready",
          message: "Payment checkout worker ready",
        },
      ]);
      test.signals.emit(signal);
      await test.run;
      expect(test.worker.stop).toHaveBeenCalledTimes(1);
      expect(test.io).toMatchObject({ stderr: [], exitCode: 0 });
      expect(test.signals.listenerCount("SIGTERM")).toBe(0);
      expect(test.signals.listenerCount("SIGINT")).toBe(0);
    },
  );

  it("reports transport loss with a nonzero exit", async () => {
    const test = harness();
    await tick();
    test.finish("transport");
    await test.run;
    expect(lines(test.io.stderr)).toEqual([
      {
        level: "error",
        service: "payment-worker",
        event: "worker_transport_failed",
        message: "Payment checkout worker transport failed",
      },
    ]);
    expect(test.io.exitCode).toBe(1);
  });

  it("reports a failed shutdown once, as a shutdown failure, without secrets", async () => {
    const test = harness(true);
    await tick();
    test.signals.emit("SIGTERM");
    await test.run;
    expect(lines(test.io.stderr)).toEqual([
      {
        level: "error",
        service: "payment-worker",
        event: "worker_shutdown_failed",
        message: "Payment checkout worker shutdown failed",
      },
    ]);
    expect(test.io.stderr.join("")).not.toContain("secret");
    expect(test.io.exitCode).toBe(1);
  });

  it("reports startup failure without announcing readiness", async () => {
    const signals = new EventEmitter();
    const io = { stdout: [] as string[], stderr: [] as string[], exitCode: 0 };
    await runCheckoutWorkerProcess({
      start: async () => {
        throw new Error("amqp://secret@private");
      },
      signals,
      stdout: (text) => io.stdout.push(text),
      stderr: (text) => io.stderr.push(text),
      fail: () => {
        io.exitCode = 1;
      },
    });
    expect(io.stdout).toEqual([]);
    expect(io.exitCode).toBe(1);
    expect(lines(io.stderr)).toEqual([
      {
        level: "error",
        service: "payment-worker",
        event: "worker_startup_failed",
        message:
          "Payment checkout worker startup failed; check configuration and dependencies",
      },
    ]);
    expect(io.stderr.join("")).not.toContain("secret");
  });
});
