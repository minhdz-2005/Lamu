import type { Channel, ConsumeMessage } from "amqplib";
import { setTimeout } from "node:timers/promises";
import { decodePaymentDelivery } from "./contracts";
import type { PaymentDelivery, PaymentQueue } from "./event-types";

type Failure = Readonly<{
  queue: PaymentQueue;
  kind: "transport" | "cancelled" | "rejected";
  attempts?: number;
  message_id?: string;
  correlation_id?: string;
}>;
type ConsumerOptions = Readonly<{
  sleep?: (milliseconds: number) => Promise<void>;
  report?: (failure: Failure) => void;
}>;
const RETRY_DELAYS = [1000, 5000, 25000] as const;
// PAY-18: only IDs that are safe to log verbatim (printable ASCII, the AMQP
// shortstr limit); anything else is left out rather than escaped or cut.
const LOGGABLE_ID = /^[\x20-\x7e]{1,255}$/;
const loggable = (value: unknown) =>
  typeof value === "string" && LOGGABLE_ID.test(value) ? value : undefined;

// The caller owns a dedicated channel and supplies the future transactional handler.
// Resolving that handler is the only success signal; transport failures never retry it.
export async function consumePaymentQueue(
  channel: Channel,
  queue: PaymentQueue,
  handle: (delivery: PaymentDelivery) => Promise<void>,
  options: ConsumerOptions = {},
): Promise<{ stop(): Promise<void> }> {
  const sleep = options.sleep ?? setTimeout;
  const fallbackReport = (failure: Failure) =>
    console.error(JSON.stringify(failure));
  const report = (
    kind: Failure["kind"],
    attempts?: number,
    message?: ConsumeMessage,
  ) => {
    const messageId = loggable(message?.properties.messageId);
    const correlationId = loggable(message?.properties.correlationId);
    const failure: Failure = {
      queue,
      kind,
      ...(attempts === undefined ? {} : { attempts }),
      ...(messageId === undefined ? {} : { message_id: messageId }),
      ...(correlationId === undefined ? {} : { correlation_id: correlationId }),
    };
    try {
      (options.report ?? fallbackReport)(failure);
    } catch {
      fallbackReport({ queue, kind: "transport" });
    }
  };
  let closed = false;
  const active = new Set<Promise<void>>();
  channel.on("close", () => {
    closed = true;
  });
  channel.on("error", () => report("transport"));

  async function process(message: ConsumeMessage): Promise<void> {
    for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
      if (closed) return;
      let succeeded = false;
      try {
        await handle(decodePaymentDelivery(queue, message));
        succeeded = true;
      } catch {
        if (closed) return;
        if (attempt < RETRY_DELAYS.length) {
          await sleep(RETRY_DELAYS[attempt]);
          continue;
        }
      }
      if (closed) return;
      if (succeeded) channel.ack(message);
      else {
        channel.nack(message, false, false);
        report("rejected", 4, message);
      }
      return;
    }
  }

  await channel.prefetch(1, false);
  const { consumerTag } = await channel.consume(
    queue,
    (message) => {
      if (message === null) {
        report("cancelled");
        return;
      }
      const pending = process(message)
        .catch(() => report("transport"))
        .finally(() => active.delete(pending));
      active.add(pending);
    },
    { noAck: false },
  );
  let stopping: Promise<void> | undefined;
  return {
    stop() {
      // Drain in-flight handlers even if cancel fails, so owned resources
      // (e.g. the database) are never released under an open transaction.
      stopping ??= (async () => {
        const cancelled = (async () => {
          if (!closed) await channel.cancel(consumerTag);
        })();
        const [cancel] = await Promise.allSettled([cancelled, ...active]);
        if (cancel.status === "rejected") throw cancel.reason;
      })();
      return stopping;
    },
  };
}
