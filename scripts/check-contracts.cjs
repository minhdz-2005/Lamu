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
  const gateway = readJson(path.join(httpBase, "gateway.openapi.json"));
  const payment = readJson(path.join(httpBase, "payment.openapi.json"));

  assertLocalRefsOnly(identity);
  assertLocalRefsOnly(gateway);
  assertLocalRefsOnly(payment);

  await Parser.validate(identity);
  await Parser.validate(gateway);
  await Parser.validate(payment);

  assert.deepEqual(
    require("./contract-projection.cjs").project(identity),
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
    const validate = ajv.compile(schema);
    const valid = validate(fixture);
    assert.ok(
      valid,
      `Fixture ${entry.fixture} failed schema ${entry.schema}: ${ajv.errorsText(validate.errors)}`,
    );
  }

  console.log(
    "PASS: HTTP OpenAPI (identity, gateway, payment), Gateway projection, and 5 Payment event schemas/fixtures",
  );
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
