// Validates Event Service message schemas (draft-07, Ajv strict) against their
// fixtures. Optional: [--from-db] <file> with one JSON envelope per line, as
// exported from outbox_events by services/event-service/scripts/smoke.sh. Each
// must match its schema and have aggregate_id === payload.event_id. --from-db
// first renders occurred_at (PostgreSQL timestamptz text) as RFC 3339 UTC, the
// form the delivery worker will publish.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const Ajv = require("ajv");
const formats = require("ajv-formats");
const dir = "shared/contracts/events/";
const files = {
  EventPublished: "event-published",
  EventUpdated: "event-updated",
  EventCancelled: "event-cancelled",
};
const ajv = new Ajv({ strict: true, allErrors: true });
formats(ajv);
const validators = Object.fromEntries(
  Object.entries(files).map(([type, file]) => [
    type,
    ajv.compile(
      JSON.parse(fs.readFileSync(`${dir}${file}.v1.schema.json`, "utf8")),
    ),
  ]),
);
function check(envelope, label) {
  const validate = validators[envelope.event_type];
  assert.ok(validate, `${label}: unknown event_type ${envelope.event_type}`);
  assert.ok(validate(envelope), `${label}: ${ajv.errorsText(validate.errors)}`);
  assert.equal(
    envelope.aggregate_id,
    envelope.payload.event_id,
    `${label}: aggregate_id`,
  );
}
for (const [type, file] of Object.entries(files)) {
  const fixture = JSON.parse(
    fs.readFileSync(`${dir}fixtures/${file}.v1.json`, "utf8"),
  );
  check(fixture, `fixture ${type}`);
  const broken = { ...fixture, payload: { ...fixture.payload, extra: true } };
  assert.ok(
    !validators[type](broken),
    `fixture ${type}: unknown payload field accepted`,
  );
}
let rows = 0;
const args = process.argv.slice(2);
const fromDb = args[0] === "--from-db";
const file = fromDb ? args[1] : args[0];
if (file) {
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const envelope = JSON.parse(line);
    if (fromDb)
      envelope.occurred_at = new Date(envelope.occurred_at).toISOString();
    check(envelope, `outbox row ${++rows}`);
  }
}
console.log(
  `PASS: ${Object.keys(files).length} Event schemas, fixtures, ${rows} outbox rows`,
);
