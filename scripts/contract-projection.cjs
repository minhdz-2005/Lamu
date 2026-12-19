const fs = require("node:fs");
const { isDeepStrictEqual } = require("node:util");
// Public (non-/internal) operations of a service contract, as the Gateway
// exposes them: /api prefix (health paths kept as is), trusted context headers
// removed, bearer security where the service marks x-gateway-auth.
function gatewayPaths(contract) {
  return Object.entries(contract.paths)
    .filter(([path]) => !path.startsWith("/internal/"))
    .map(([path, item]) => {
      for (const op of Object.values(item)) {
        op.parameters = (op.parameters || []).filter(
          (p) => !["X-User-Id", "X-Session-Id"].includes(p.name),
        );
        op.security = op["x-gateway-auth"] ? [{ bearerAuth: [] }] : [];
      }
      return [path.endsWith("z") ? path : "/api" + path, item];
    });
}
// Event routes are appended after Identity's. Gateway health stays Identity's;
// a path or schema name collision fails instead of silently overwriting.
function mergeEvent(gateway, event) {
  for (const [path, item] of gatewayPaths(JSON.parse(JSON.stringify(event)))) {
    if (!path.startsWith("/api/")) continue;
    if (gateway.paths[path]) throw new Error("Gateway path collision: " + path);
    gateway.paths[path] = item;
  }
  for (const [name, schema] of Object.entries(event.components.schemas)) {
    const existing = gateway.components.schemas[name];
    if (existing && !isDeepStrictEqual(existing, schema))
      throw new Error("Gateway schema collision: " + name);
    gateway.components.schemas[name] = JSON.parse(JSON.stringify(schema));
  }
  gateway.info.description +=
    " Event routes are projected from event.openapi.json " +
    event.info.version +
    ".";
}
// Gateway-owned route documents (composition, registration proxy) already use
// /api paths and reuse upstream schemas; merged last with the collision rule.
function mergeGatewayOwned(gateway, doc, label, fileName) {
  for (const [path, item] of Object.entries(doc.paths)) {
    if (gateway.paths[path]) throw new Error("Gateway path collision: " + path);
    gateway.paths[path] = JSON.parse(JSON.stringify(item));
  }
  for (const [name, schema] of Object.entries(doc.components.schemas)) {
    if (gateway.components.schemas[name])
      throw new Error("Gateway schema collision: " + name);
    gateway.components.schemas[name] = JSON.parse(JSON.stringify(schema));
  }
  gateway.info.description +=
    " " + label + " from " + fileName + " " + doc.info.version + ".";
}
function project(
  identity,
  event,
  composition,
  registration,
  notification,
  payment,
) {
  const gateway = JSON.parse(JSON.stringify(identity));
  gateway.info.title = identity.info.title.replace(/^Identity/, "Gateway");
  gateway.servers = [{ url: "http://localhost:8080" }];
  gateway.paths = Object.fromEntries(gatewayPaths(gateway));
  gateway.paths["/readyz"].get.responses["200"].description = "Identity ready";
  if (event) mergeEvent(gateway, event);
  if (event && composition)
    mergeGatewayOwned(
      gateway,
      composition,
      "Composition routes",
      "gateway-composition.openapi.json",
    );
  if (registration)
    mergeGatewayOwned(
      gateway,
      registration,
      "Registration routes",
      "gateway-registration.openapi.json",
    );
  if (notification)
    mergeGatewayOwned(
      gateway,
      notification,
      "Notification routes",
      "gateway-notification.openapi.json",
    );
  if (payment)
    mergeGatewayOwned(
      gateway,
      payment,
      "Payment routes",
      "gateway-payment.openapi.json",
    );
  return gateway;
}
module.exports = { project };
if (require.main === module) {
  const read = (name) =>
    JSON.parse(fs.readFileSync("shared/contracts/http/" + name, "utf8"));
  fs.writeFileSync(
    "shared/contracts/http/gateway.openapi.json",
    JSON.stringify(
      project(
        read("identity.openapi.json"),
        read("event.openapi.json"),
        read("gateway-composition.openapi.json"),
        read("gateway-registration.openapi.json"),
        read("gateway-notification.openapi.json"),
        read("gateway-payment.openapi.json"),
      ),
      null,
      2,
    ) + "\n",
  );
  console.log(
    "Generated Gateway projection from Identity, Event, composition, registration, notification and payment contracts",
  );
}
