import type { OutboxRepository } from "../infrastructure/outbox.repository";
import type { PaymentEnvelope } from "./event-types";
import { paymentPublication, type Publication } from "./contracts";

// PAY-10 transactional outbox relay (DEC-14: one active relay per deployment).
// Reads committed rows in id order, publishes with publisher confirms and
// marks a row only after the broker confirmed a routed message. Anything
// uncertain leaves the row unpublished, so it is republished later with the
// same event_id (at-least-once; consumers dedupe by message_id).
export type PublishOutcome = "ROUTED" | "UNROUTABLE";

export interface OutboxPublisher {
  // Resolves after the broker confirm; rejects on nack, timeout or transport loss.
  publish(publication: Publication, content: Buffer): Promise<PublishOutcome>;
}

export type RelayFailure =
  | { readonly kind: "poll-failed" }
  | {
      readonly kind:
        | "invalid-event"
        | "publish-failed"
        | "unroutable"
        | "mark-failed";
      readonly outbox_id: string;
    };

export interface OutboxRelayOptions {
  readonly intervalMs: number;
  readonly batchSize: number;
  // Static fields only: never forward error objects, payloads or URLs.
  report(failure: RelayFailure): void;
}

export interface OutboxRelay {
  stop(): Promise<void>;
}

export function startOutboxRelay(
  repository: OutboxRepository,
  publisher: OutboxPublisher,
  options: OutboxRelayOptions,
): OutboxRelay {
  const { intervalMs, batchSize } = options;
  if (
    !Number.isSafeInteger(intervalMs) ||
    intervalMs < 1 ||
    !Number.isSafeInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > 1000
  )
    throw new Error("Invalid outbox relay options");
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();

  async function pass(): Promise<void> {
    let rows;
    try {
      rows = await repository.unpublished(batchSize);
    } catch {
      options.report({ kind: "poll-failed" });
      return;
    }
    for (const row of rows) {
      if (stopping) return;
      const outboxId = row.id;
      let publication: Publication;
      try {
        publication = paymentPublication(row.envelope as PaymentEnvelope, {
          correlationId: row.correlationId,
          causationId: row.causationId,
        });
      } catch {
        // A poison row stays unpublished for operators; it must not block
        // every later payment result.
        options.report({ kind: "invalid-event", outbox_id: outboxId });
        continue;
      }
      let outcome: PublishOutcome;
      try {
        outcome = await publisher.publish(
          publication,
          Buffer.from(JSON.stringify(row.envelope)),
        );
      } catch {
        options.report({ kind: "publish-failed", outbox_id: outboxId });
        return;
      }
      if (outcome !== "ROUTED") {
        options.report({ kind: "unroutable", outbox_id: outboxId });
        return;
      }
      try {
        await repository.markPublished(outboxId);
      } catch {
        options.report({ kind: "mark-failed", outbox_id: outboxId });
        return;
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
