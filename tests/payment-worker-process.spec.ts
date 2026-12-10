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

describe("PAY-05 checkout worker process lifecycle", () => {
  it.each(["SIGTERM", "SIGINT"])(
    "drains on %s and exits cleanly",
    async (signal) => {
      const test = harness();
      await tick();
      expect(test.io.stdout).toEqual(["Payment checkout worker ready\n"]);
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
    expect(test.io.stderr).toEqual([
      "Payment checkout worker transport failed\n",
    ]);
    expect(test.io.exitCode).toBe(1);
  });

  it("reports a failed shutdown once, as a shutdown failure, without secrets", async () => {
    const test = harness(true);
    await tick();
    test.signals.emit("SIGTERM");
    await test.run;
    expect(test.io.stderr).toEqual([
      "Payment checkout worker shutdown failed\n",
    ]);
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
    expect(io).toEqual({
      stdout: [],
      stderr: [
        "Payment checkout worker startup failed; check configuration and dependencies\n",
      ],
      exitCode: 1,
    });
  });
});
