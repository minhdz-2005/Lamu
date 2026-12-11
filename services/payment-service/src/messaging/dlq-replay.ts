import type { ConfirmChannel, GetMessage } from "amqplib";
import { PAYMENT_CATALOG } from "./catalog";
import { confirmPublisher } from "./confirm-publisher";

// PAY-17 (BR-ASY-04): an operator replays dead letters one at a time with
// the same message_id, so consumer dedupe still blocks repeated writes.
export type ReplayStop =
  | "DONE" // replayed the requested count
  | "EMPTY" // the DLQ ran out first
  | "UNREPLAYABLE" // not a catalog event of this queue; left in the DLQ
  | "UNROUTABLE" // the broker had no binding; left in the DLQ
  | "NOT_CONFIRMED"; // no publisher confirm; left in the DLQ
export interface ReplayReport {
  readonly queue: string;
  readonly replayed: number;
  readonly stopped: ReplayStop;
  readonly message_ids: readonly string[];
}
export class DlqReplayError extends Error {
  constructor(readonly code: "UNKNOWN_QUEUE" | "INVALID_COUNT" | "USAGE") {
    super(code);
    this.name = "DlqReplayError";
  }
}
export type ReplayChannel = Pick<
  ConfirmChannel,
  "get" | "ack" | "publish" | "on"
>;
export interface ReplayOptions {
  readonly confirmTimeoutMs: number;
}

const MAX_COUNT = 100;
// Broker bookkeeping added on dead-lettering; never sent back.
const DEATH_HEADER = /^x-(death|first-death-|last-death-)/;

function route(queue: string, message: GetMessage) {
  const { type, messageId } = message.properties;
  if (typeof messageId !== "string" || messageId === "") return undefined;
  const ownQueue = PAYMENT_CATALOG.queues.find(
    (entry) => entry.name === queue,
  )!;
  const event = PAYMENT_CATALOG.events.find(
    (entry) => entry.eventType === type,
  );
  if (
    !event ||
    !ownQueue.bindings.some(
      (binding) =>
        binding.exchange === event.exchange &&
        binding.routingKey === event.routingKey,
    )
  )
    return undefined;
  return { event, messageId };
}

function liveHeaders(headers: GetMessage["properties"]["headers"]) {
  return Object.fromEntries(
    Object.entries(headers ?? {}).filter(([key]) => !DEATH_HEADER.test(key)),
  );
}

// One message at a time: get without auto-ACK, publish to the original
// exchange and routing key with the same properties, and ACK the dead letter
// only after a routed publisher confirm. On any stop the current message
// stays unacked; closing the channel returns it to its DLQ.
export async function replayDeadLetters(
  channel: ReplayChannel,
  queue: string,
  count: number,
  options: ReplayOptions,
): Promise<ReplayReport> {
  const ownQueue = PAYMENT_CATALOG.queues.find((entry) => entry.name === queue);
  if (!ownQueue) throw new DlqReplayError("UNKNOWN_QUEUE");
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_COUNT)
    throw new DlqReplayError("INVALID_COUNT");
  const publisher = confirmPublisher(channel as ConfirmChannel, options);
  const replayed: string[] = [];
  const report = (stopped: ReplayStop): ReplayReport =>
    Object.freeze({
      queue,
      replayed: replayed.length,
      stopped,
      message_ids: Object.freeze([...replayed]),
    });
  while (replayed.length < count) {
    const message = await channel.get(ownQueue.dlq, { noAck: false });
    if (!message) return report("EMPTY");
    const target = route(queue, message);
    if (!target) return report("UNREPLAYABLE");
    const { properties } = message;
    let outcome;
    try {
      outcome = await publisher.publish(
        {
          exchange: target.event.exchange,
          routingKey: target.event.routingKey,
          options: {
            persistent: true,
            contentType: properties.contentType,
            messageId: target.messageId,
            type: target.event.eventType,
            timestamp: properties.timestamp,
            correlationId: properties.correlationId,
            headers: liveHeaders(properties.headers),
            mandatory: true,
          },
        },
        message.content,
      );
    } catch {
      return report("NOT_CONFIRMED");
    }
    if (outcome !== "ROUTED") return report("UNROUTABLE");
    channel.ack(message);
    replayed.push(target.messageId);
  }
  return report("DONE");
}

export interface ReplayArgs {
  readonly queue: string;
  readonly count: number;
}

export function parseReplayArgs(argv: readonly string[]): ReplayArgs {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const [flag, value] = [argv[index], argv[index + 1]];
    if (
      (flag !== "--queue" && flag !== "--count") ||
      value === undefined ||
      values.has(flag)
    )
      throw new DlqReplayError("USAGE");
    values.set(flag, value);
  }
  const queue = values.get("--queue");
  if (!queue) throw new DlqReplayError("USAGE");
  const text = values.get("--count") ?? "1";
  if (!/^[1-9][0-9]{0,2}$/.test(text))
    throw new DlqReplayError("INVALID_COUNT");
  return Object.freeze({ queue, count: Number(text) });
}
