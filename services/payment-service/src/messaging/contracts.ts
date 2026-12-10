import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { TextDecoder } from "node:util";
import type { ConsumeMessage, Options } from "amqplib";
import { UUID_REGEX } from "@lamu/runtime";
import { EVENT_CONTRACTS_DIR, PAYMENT_CATALOG, freezeOwned } from "./catalog";
import type {
  PaymentEnvelope,
  PaymentEventType,
  PaymentQueue,
  PaymentDelivery,
  TransportContext,
  InboundPaymentEnvelope,
} from "./event-types";
export type {
  PaymentEnvelope,
  PaymentEventType,
  PaymentQueue,
  PaymentDelivery,
  TransportContext,
} from "./event-types";

export class PaymentContractError extends Error {
  constructor(
    readonly code:
      | "INVALID_EVENT"
      | "INVALID_METADATA"
      | "UNEXPECTED_ROUTE"
      | "UNEXPECTED_QUEUE"
      | "NOT_PAYMENT_EVENT",
  ) {
    super("Payment event rejected: " + code);
    this.name = "PaymentContractError";
  }
}
const ajv = new Ajv({ strict: true, allErrors: false, coerceTypes: false });
addFormats(ajv);
const validators = new Map<string, ValidateFunction>();
for (const entry of PAYMENT_CATALOG.events)
  validators.set(
    entry.eventType,
    ajv.compile(
      JSON.parse(
        readFileSync(resolve(EVENT_CONTRACTS_DIR, entry.schema), "utf8"),
      ),
    ),
  );

function aggregateId(event: PaymentEnvelope): string {
  switch (event.event_type) {
    case "ReservationCreated":
      return event.payload.reservation_id;
    case "EventCancelled":
      return event.payload.event_id;
    case "PaymentSucceeded":
    case "PaymentFailed":
      return event.payload.payment_id;
    case "RefundCompleted":
      return event.payload.refund_id;
  }
}

export function validatePaymentEvent(value: unknown): value is PaymentEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.event_type !== "string" ||
    !validators.get(candidate.event_type)?.(value)
  )
    return false;
  // Canonical schema validation above establishes the discriminated envelope type.
  const event = value as PaymentEnvelope;
  return event.aggregate_id === aggregateId(event);
}

function transportContext(context: TransportContext) {
  const correlationId = context.correlationId ?? undefined;
  const causationId = context.causationId ?? undefined;
  if (
    (correlationId !== undefined &&
      (typeof correlationId !== "string" ||
        Buffer.byteLength(correlationId, "utf8") > 255)) ||
    (causationId !== undefined &&
      (typeof causationId !== "string" || !UUID_REGEX.test(causationId)))
  )
    throw new PaymentContractError("INVALID_METADATA");
  return { correlationId, causationId };
}

function epochSeconds(event: PaymentEnvelope) {
  const timestamp = Math.floor(Date.parse(event.occurred_at) / 1000);
  if (!Number.isSafeInteger(timestamp) || timestamp < 0)
    throw new PaymentContractError("INVALID_METADATA");
  return timestamp;
}

function parseContent(content: Buffer): PaymentEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(content),
    );
  } catch {
    throw new PaymentContractError("INVALID_EVENT");
  }
  if (!validatePaymentEvent(parsed))
    throw new PaymentContractError("INVALID_EVENT");
  return parsed;
}

function deliveryMetadata(
  event: PaymentEnvelope,
  properties: ConsumeMessage["properties"],
) {
  const headers = properties.headers;
  if (
    headers !== undefined &&
    (headers === null || typeof headers !== "object" || Array.isArray(headers))
  )
    throw new PaymentContractError("INVALID_METADATA");
  if (headers?.causation_id === null)
    throw new PaymentContractError("INVALID_METADATA");
  const context = transportContext({
    correlationId: properties.correlationId,
    causationId: headers?.causation_id,
  });
  if (
    properties.messageId !== event.event_id ||
    properties.type !== event.event_type ||
    properties.timestamp !== epochSeconds(event) ||
    properties.deliveryMode !== 2
  )
    throw new PaymentContractError("INVALID_METADATA");
  return context;
}

export function decodePaymentDelivery(
  queue: PaymentQueue,
  message: Pick<ConsumeMessage, "content" | "fields" | "properties">,
): PaymentDelivery {
  const ownQueue = PAYMENT_CATALOG.queues.find((entry) => entry.name === queue);
  if (!ownQueue) throw new PaymentContractError("UNEXPECTED_QUEUE");
  const event = parseContent(message.content);
  const descriptor = PAYMENT_CATALOG.events.find(
    (entry) => entry.eventType === event.event_type,
  )!;
  if (
    !ownQueue.bindings.some(
      (binding) =>
        binding.exchange === descriptor.exchange &&
        binding.routingKey === descriptor.routingKey,
    ) ||
    message.fields.exchange !== descriptor.exchange ||
    message.fields.routingKey !== descriptor.routingKey
  )
    throw new PaymentContractError("UNEXPECTED_ROUTE");
  const context = deliveryMetadata(event, message.properties);
  return freezeOwned({
    event: event as InboundPaymentEnvelope,
    messageId: event.event_id,
    timestamp: epochSeconds(event),
    ...context,
  });
}

export type Publication = Readonly<{
  exchange: string;
  routingKey: string;
  options: Options.Publish;
}>;

export function paymentPublication(
  event: PaymentEnvelope,
  context: TransportContext = {},
): Publication {
  if (!validatePaymentEvent(event))
    throw new PaymentContractError("INVALID_EVENT");
  if (event.producer !== "payment")
    throw new PaymentContractError("NOT_PAYMENT_EVENT");
  const descriptor = PAYMENT_CATALOG.events.find(
    (entry) => entry.eventType === event.event_type,
  )!;
  const metadata = transportContext(context);
  return freezeOwned({
    exchange: descriptor.exchange,
    routingKey: descriptor.routingKey,
    options: {
      persistent: true,
      contentType: "application/json",
      messageId: event.event_id,
      type: event.event_type,
      timestamp: epochSeconds(event),
      correlationId: metadata.correlationId,
      ...(metadata.causationId === undefined
        ? {}
        : { headers: { causation_id: metadata.causationId } }),
      mandatory: event.event_type !== "RefundCompleted",
    },
  });
}
