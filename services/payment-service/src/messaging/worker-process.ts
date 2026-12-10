import type { CheckoutWorker } from "./checkout-worker";

export interface WorkerProcess {
  start(): Promise<CheckoutWorker>;
  signals: {
    once(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown;
    removeListener(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown;
  };
  stdout(text: string): void;
  stderr(text: string): void;
  fail(): void;
}

// Static messages only: never print errors, URLs or configuration values.
export async function runCheckoutWorkerProcess(
  host: WorkerProcess,
): Promise<void> {
  let worker: CheckoutWorker;
  try {
    worker = await host.start();
  } catch {
    host.stderr(
      "Payment checkout worker startup failed; check configuration and dependencies\n",
    );
    host.fail();
    return;
  }
  // A rejected stop() always settles completion as "cleanup-failed", which
  // reports it below; reporting here too would duplicate the message.
  const shutdown = () => {
    void worker.stop().catch(() => host.fail());
  };
  host.signals.once("SIGTERM", shutdown);
  host.signals.once("SIGINT", shutdown);
  host.stdout("Payment checkout worker ready\n");
  try {
    const outcome = await worker.completion;
    if (outcome !== "stopped") {
      host.stderr(
        outcome === "transport"
          ? "Payment checkout worker transport failed\n"
          : "Payment checkout worker shutdown failed\n",
      );
      host.fail();
    }
  } finally {
    host.signals.removeListener("SIGTERM", shutdown);
    host.signals.removeListener("SIGINT", shutdown);
  }
}
