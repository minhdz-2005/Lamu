import Ajv, { type ValidateFunction } from "ajv";
import formats from "ajv-formats";
import fs from "node:fs";
import path from "node:path";
import type { StoredEnvelope } from "./outbox.repository";

// Validates a stored envelope against shared/contracts/events/*.v1.schema.json
// before it leaves the service: a row that does not match is PARKED, never
// published (consumers rely on the schema).
const FILES: Record<string, string> = {
  EventPublished: "event-published",
  EventUpdated: "event-updated",
  EventCancelled: "event-cancelled",
};
const ajv = new Ajv({ strict: true, allErrors: false });
formats(ajv);
const validators = new Map<string, ValidateFunction>();
for (const [type, file] of Object.entries(FILES)) {
  const schema = JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, `../../../../shared/contracts/events/${file}.v1.schema.json`),
      "utf8",
    ),
  );
  validators.set(type, ajv.compile(schema));
}

export function validEnvelope(envelope: StoredEnvelope): boolean {
  if (!validators.get(envelope.event_type)?.(envelope)) return false;
  return envelope.aggregate_id === envelope.payload.event_id;
}
