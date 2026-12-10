import type { SettlementRepository } from "../application/settle-payment";
import type { Settlement } from "../domain/payment";

// PAY-07 mock provider: the persisted settlement_due_at is the only source of
// truth (DEC-12), so a restart simply resumes polling; no in-memory timers
// decide anything. One pass at a time, one settlement at a time.
export type SettlementFailure =
  | { readonly kind: "poll-failed" }
  | { readonly kind: "settlement-failed"; readonly payment_id: string };

export interface MockSettlementOptions {
  readonly intervalMs: number;
  readonly batchSize: number;
  // Static fields only: never forward error objects, SQL or URLs.
  report(failure: SettlementFailure): void;
}

export interface MockSettlementPoller {
  stop(): Promise<void>;
}

const MOCK_SUCCESS: Settlement = Object.freeze({ outcome: "SUCCEEDED" });

export function startMockSettlementPoller(
  repository: Pick<SettlementRepository, "dueCandidates" | "settle">,
  options: MockSettlementOptions,
): MockSettlementPoller {
  const { intervalMs, batchSize } = options;
  if (
    !Number.isSafeInteger(intervalMs) ||
    intervalMs < 1 ||
    !Number.isSafeInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > 1000
  )
    throw new Error("Invalid mock settlement poller options");
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();

  async function pass(): Promise<void> {
    let candidates;
    try {
      candidates = await repository.dueCandidates(batchSize);
    } catch {
      options.report({ kind: "poll-failed" });
      return;
    }
    for (const candidate of candidates) {
      if (stopping) return;
      try {
        await repository.settle(candidate, MOCK_SUCCESS);
      } catch {
        // The transaction rolled back; the row stays PENDING and due, so a
        // later pass retries it.
        options.report({
          kind: "settlement-failed",
          payment_id: candidate.paymentId,
        });
      }
    }
  }

  function run() {
    timer = undefined;
    current = pass().then(() => {
      if (!stopping) timer = setTimeout(run, intervalMs);
    });
  }
  run();

  return {
    async stop() {
      stopping = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await current;
    },
  };
}
