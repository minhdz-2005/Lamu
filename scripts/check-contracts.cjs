const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const Parser = require("@apidevtools/swagger-parser");
const Ajv = require("ajv");
const addFormats = require("ajv-formats");

const httpBase = "shared/contracts/http/";
const eventsBase = "shared/contracts/events/";

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function assertLocalRefsOnly(value) {
  if (!value || typeof value !== "object") return;
  for (const [k, v] of Object.entries(value)) {
    if (k === "$ref") {
      assert.ok(
        typeof v === "string" && v.startsWith("#/"),
        `Only local document references allowed, got: ${String(v)}`,
      );
    } else {
      assertLocalRefsOnly(v);
    }
  }
}

(async () => {
  const identity = readJson(path.join(httpBase, "identity.openapi.json"));
  const event = readJson(path.join(httpBase, "event.openapi.json"));
  const gateway = readJson(path.join(httpBase, "gateway.openapi.json"));
  const payment = readJson(path.join(httpBase, "payment.openapi.json"));
  // References Event schemas, so it is only valid inside the projection.
  const composition = readJson(
    path.join(httpBase, "gateway-composition.openapi.json"),
  );
  const registration = readJson(
    path.join(httpBase, "gateway-registration.openapi.json"),
  );
  const notification = readJson(
    path.join(httpBase, "gateway-notification.openapi.json"),
  );
  const gatewayPayment = readJson(
    path.join(httpBase, "gateway-payment.openapi.json"),
  );

  for (const doc of [
    identity,
    event,
    composition,
    registration,
    notification,
    gatewayPayment,
    gateway,
    payment,
  ])
    assertLocalRefsOnly(doc);
  // Parser.validate may dereference in place, so it gets copies.
  for (const doc of [identity, event, gateway, payment])
    await Parser.validate(JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(
    require("./contract-projection.cjs").project(
      identity,
      event,
      composition,
      registration,
      notification,
      gatewayPayment,
    ),
    gateway,
  );

  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);

  const paymentCatalog = readJson(
    path.join(eventsBase, "payment.catalog.v1.json"),
  );
  assert.equal(paymentCatalog.deadLetterExchange.name, "luma.dead");
  assert.equal(paymentCatalog.deadLetterExchange.type, "direct");
  assert.equal(paymentCatalog.events.length, 5);

  for (const entry of paymentCatalog.events) {
    const schema = readJson(path.join(eventsBase, entry.schema));
    const fixture = readJson(path.join(eventsBase, entry.fixture));
    assert.equal(
      fixture.producer,
      entry.producer,
      `Producer mismatch between ${entry.fixture} and Payment catalog`,
    );
    const validate = ajv.compile(schema);
    const valid = validate(fixture);
    assert.ok(
      valid,
      `Fixture ${entry.fixture} failed schema ${entry.schema}: ${ajv.errorsText(validate.errors)}`,
    );
  }

  console.log(
    "PASS: HTTP OpenAPI (identity, event, gateway, payment), Gateway projection with composition/registration/notification, and 5 Payment event schemas/fixtures",
  );
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
