// The Gateway is the only ingress, which is what lets event-service trust
// X-User-Id (services/event-service/src/api/identity.guard.ts). A published
// database or service port would silently break that assumption, so the
// topology is checked instead of only documented.
const fs = require("node:fs");

function publishedPorts(file) {
  const published = [];
  let service = null;
  let inPorts = false;
  fs.readFileSync(file, "utf8")
    .split(/\r?\n/)
    .forEach((line, index) => {
      const named = line.match(/^  ([a-z0-9-]+):\s*$/);
      if (named) {
        service = named[1];
        inPorts = false;
        return;
      }
      const ports = line.match(/^    ports:\s*(.*)$/);
      if (ports) {
        const inline = [...ports[1].matchAll(/"([^"]+)"/g)];
        for (const mapping of inline)
          published.push({ service, line: index + 1, mapping: mapping[1] });
        inPorts = !inline.length;
        return;
      }
      if (inPorts) {
        const entry = line.match(/^      - "?([^"\s]+)"?\s*$/);
        if (entry)
          published.push({ service, line: index + 1, mapping: entry[1] });
        else if (line.trim() && !line.startsWith("        ")) inPorts = false;
      }
    });
  return published;
}

// ${VAR:-default} keeps its default: the mapping that ships is the one checked.
const expand = (mapping) =>
  mapping
    .replace(/\$\{[^:}]+:-([^}]*)\}/g, "$1")
    .replace(/\$\{[^}]+\}/g, "unset");

function loopbackBound(mapping) {
  const parts = expand(mapping).split(":");
  // HOST:CONTAINER has no bind address, and Docker publishes it on 0.0.0.0.
  if (parts.length < 3) return false;
  const bind = parts.slice(0, -2).join(":");
  return /^(127\.0\.0\.1|\[::1\])$/.test(bind);
}

describe("docker-compose.yml", () => {
  const published = publishedPorts("docker-compose.yml");
  test("publishes ports, so the scan is not vacuous", () =>
    expect(published.length).toBeGreaterThan(0));
  test("the Gateway is the only exposed business service", () =>
    expect(
      published
        .filter(
          (p) =>
            !p.service.endsWith("-db") &&
            !["rabbitmq", "mailpit"].includes(p.service),
        )
        .map((p) => p.service),
    ).toEqual(["gateway"]));
  test("no database is reachable from the host", () =>
    expect(
      published.filter((p) => p.service.endsWith("-db")).map((p) => p.service),
    ).toEqual([]));
  test("every published port is bound to the loopback interface", () =>
    expect(
      published.filter((p) => !loopbackBound(p.mapping)).map((p) => p.mapping),
    ).toEqual([]));
});

// Host-run dev: services on the host need the databases and the broker, so
// ports are allowed here - but only on the loopback interface.
describe("docker-compose.dev.yml", () => {
  const published = publishedPorts("docker-compose.dev.yml");
  test("publishes ports, so the scan is not vacuous", () =>
    expect(published.length).toBeGreaterThan(0));
  test("exposes only databases and the broker, never a service", () =>
    expect(
      published
        .filter((p) => !p.service.endsWith("-db") && p.service !== "rabbitmq")
        .map((p) => p.service),
    ).toEqual(["mailpit"]));
  test("every published port is bound to the loopback interface", () =>
    expect(
      published.filter((p) => !loopbackBound(p.mapping)).map((p) => p.mapping),
    ).toEqual([]));
});
