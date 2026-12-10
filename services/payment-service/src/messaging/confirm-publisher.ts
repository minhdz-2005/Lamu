import type { ConfirmChannel, Message } from "amqplib";
import type { Publication } from "./contracts";
import type { OutboxPublisher, PublishOutcome } from "./outbox.worker";

export interface ConfirmPublisherOptions {
  // A confirm that never arrives is treated as a failure: the row stays
  // unpublished and the same event_id is sent again later.
  readonly confirmTimeoutMs: number;
}

// Publisher confirms plus mandatory returns. The broker sends basic.return
// before basic.ack for an unroutable mandatory message, so a return seen by
// the time the confirm arrives marks that message UNROUTABLE. The relay
// publishes one message at a time, so the message id is an unambiguous key.
export function confirmPublisher(
  channel: ConfirmChannel,
  options: ConfirmPublisherOptions,
): OutboxPublisher {
  const { confirmTimeoutMs } = options;
  if (!Number.isSafeInteger(confirmTimeoutMs) || confirmTimeoutMs < 1)
    throw new Error("Invalid confirm publisher options");
  const returned = new Set<string>();
  channel.on("return", (message: Message) => {
    const id = message.properties.messageId;
    if (typeof id === "string") returned.add(id);
  });

  return {
    publish(publication: Publication, content: Buffer) {
      const messageId = String(publication.options.messageId);
      returned.delete(messageId);
      return new Promise<PublishOutcome>((resolve, reject) => {
        let settled = false;
        const finish = (error?: unknown) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error) reject(new Error("Outbox publish was not confirmed"));
          else resolve(returned.delete(messageId) ? "UNROUTABLE" : "ROUTED");
        };
        const timer = setTimeout(
          () => finish(new Error("timeout")),
          confirmTimeoutMs,
        );
        try {
          channel.publish(
            publication.exchange,
            publication.routingKey,
            content,
            publication.options,
            (error) => finish(error ?? undefined),
          );
        } catch (error) {
          finish(error ?? new Error("publish failed"));
        }
      });
    },
  };
}
