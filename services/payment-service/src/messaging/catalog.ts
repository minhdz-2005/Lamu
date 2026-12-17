import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PaymentEventType, PaymentQueue } from "./event-types";

interface CatalogEvent {
  readonly eventType: PaymentEventType;
  readonly exchange: string;
  readonly routingKey: string;
  readonly aggregateType: string;
  readonly producer: string;
  readonly consumers: readonly string[];
  readonly schema: string;
  readonly fixture: string;
}
interface CatalogQueue {
  readonly name: PaymentQueue;
  readonly dlq: string;
  readonly prefetch: number;
  readonly bindings: readonly {
    readonly exchange: string;
    readonly routingKey: string;
  }[];
  // Optional queue-level TTL. Queue arguments are immutable, so this must match
  // what the producer declares for the same consumer queue (see event-service
  // CONSUMER_QUEUES in services/event-service/src/messaging/event-messages.ts).
  readonly ttlMs?: number;
}
interface PaymentCatalog {
  readonly version: string;
  readonly scope: string;
  readonly deadLetterExchange: {
    readonly name: string;
    readonly type: "direct";
    readonly durable: true;
  };
  readonly events: readonly CatalogEvent[];
  readonly queues: readonly CatalogQueue[];
}

// Works from both src/messaging and the tsc dist/messaging output, independent of cwd.
export const EVENT_CONTRACTS_DIR = resolve(
  __dirname,
  "../../../../shared/contracts/events",
);

// Only call on newly parsed/constructed values that this module owns.
export function freezeOwned<T>(value: T): Readonly<T> {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freezeOwned(child);
    Object.freeze(value);
  }
  return value;
}

export const PAYMENT_CATALOG: PaymentCatalog = freezeOwned<PaymentCatalog>(
  JSON.parse(
    readFileSync(
      resolve(EVENT_CONTRACTS_DIR, "payment.catalog.v1.json"),
      "utf8",
    ),
  ),
);
