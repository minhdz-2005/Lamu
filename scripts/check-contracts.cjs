const fs = require("node:fs");
const assert = require("node:assert/strict");
const Parser = require("@apidevtools/swagger-parser");
const base = "shared/contracts/http/";
function read(name) {
  return JSON.parse(fs.readFileSync(base + name, "utf8"));
}
function refs(value) {
  if (!value || typeof value !== "object") return;
  for (const [k, v] of Object.entries(value)) {
    if (k === "$ref")
      assert.ok(
        typeof v === "string" && v.startsWith("#/"),
        "Only local document references allowed",
      );
    else refs(v);
  }
}
(async () => {
  const identity = read("identity.openapi.json"),
    event = read("event.openapi.json"),
    gateway = read("gateway.openapi.json"),
    // References Event schemas, so it is only valid inside the projection.
    composition = read("gateway-composition.openapi.json"),
    registration = read("gateway-registration.openapi.json"),
    notification = read("gateway-notification.openapi.json");
  refs(identity);
  refs(composition);
  refs(event);
  refs(registration);
  refs(notification);
  refs(gateway);
  // Parser.validate may dereference in place, so it gets copies.
  for (const doc of [identity, event, gateway])
    await Parser.validate(JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(
    require("./contract-projection.cjs").project(
      identity,
      event,
      composition,
      registration,
      notification,
    ),
    gateway,
  );
  console.log(
    "PASS: local references, OpenAPI documents and Gateway projection",
  );
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
