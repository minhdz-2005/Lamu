// PAY-21 handoff checklist, automated: the runbook must keep up with the code
// it describes (configuration, commands, routes, queues, links) and must not
// carry secrets.
import * as fs from "node:fs";
import * as path from "node:path";

const root = path.resolve(__dirname, "..");
const runbookPath = "services/payment-service/docs/PAYMENT_RUNBOOK.md";
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const runbook = () => read(runbookPath);
const json = (file: string) => JSON.parse(read(file));
const sources = (dir: string): string[] =>
  fs
    .readdirSync(path.join(root, dir), { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory()
        ? e.name === "generated"
          ? []
          : sources(`${dir}/${e.name}`)
        : e.name.endsWith(".ts")
          ? [`${dir}/${e.name}`]
          : [],
    );
// Table rows of one numbered section: where each fact must be listed.
const tableOf = (number: number) => {
  const start = runbook().indexOf(`\n## ${number}. `);
  const end = runbook().indexOf("\n## ", start + 1);
  expect(start).toBeGreaterThan(0);
  return runbook()
    .slice(start, end < 0 ? undefined : end)
    .split("\n")
    .filter((line) => line.startsWith("| "))
    .join("\n");
};

describe("PAY-21 Payment runbook (handoff checklist)", () => {
  it("has the agreed sections in order", () => {
    const headings = [...runbook().matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(headings).toEqual([
      "1. Tổng quan",
      "2. Cấu hình",
      "3. Build, migrate, test",
      "4. Chạy service",
      "5. Hợp đồng API và event",
      "6. Vận hành",
      "7. Demo nghiệm thu",
      "8. Bù trừ và đối soát",
      "9. Triển khai và rollback",
      "10. Giới hạn còn mở",
      "11. Checklist bàn giao",
    ]);
  });

  it("lists every environment variable Payment reads in the config table", () => {
    const names = new Set<string>(["HTTP_LOG"]);
    for (const file of sources("services/payment-service/src"))
      for (const match of read(file).matchAll(
        /(?:process\.env|\benv)\.([A-Z][A-Z0-9_]+)|\b(?:integer|url)\(\s*"([A-Z][A-Z0-9_]+)"/g,
      ))
        names.add(match[1] ?? match[2]);
    expect(names.size).toBeGreaterThan(10);
    const table = tableOf(2);
    expect(
      [...names].filter((name) => !table.includes("`" + name + "`")),
    ).toEqual([]);
  });

  it("only cites npm scripts that exist", () => {
    const rootScripts = json("package.json").scripts as Record<string, string>;
    const paymentScripts = json("services/payment-service/package.json")
      .scripts as Record<string, string>;
    const cited = [
      ...runbook().matchAll(/npm run ([\w:-]+)( -w @lamu\/payment)?/g),
    ];
    expect(cited.length).toBeGreaterThan(5);
    const missing = cited
      .filter(([, name, payment]) =>
        payment ? !(name in paymentScripts) : !(name in rootScripts),
      )
      .map(([text]) => text);
    expect(missing).toEqual([]);
  });

  it("explains the demo and the gates by their npm commands", () => {
    const text = runbook();
    for (const command of [
      "npm run demo:payment",
      "npm run test:payment:compose",
      "npm run test:payment:checkout",
      "npm run test:payment:db",
      "npm run test:m1",
      "npm run dlq:replay -w @lamu/payment",
    ])
      expect(text).toContain(command);
  });

  it("tabulates every Payment HTTP route, exchange, routing key and queue", () => {
    const text = tableOf(5);
    const routes = Object.keys(
      json("shared/contracts/http/payment.openapi.json").paths,
    );
    const catalog = json("shared/contracts/events/payment.catalog.v1.json");
    // Each as its own code span: "GET /readyz`", "`payment.checkout`".
    const cells = [
      ...routes.map((route) => ` ${route}\``),
      ...catalog.events.flatMap(
        (e: { exchange: string; routingKey: string }) => [
          `\`${e.exchange}\``,
          `\`${e.routingKey}\``,
        ],
      ),
      ...catalog.queues
        .flatMap((q: { name: string }) => [q.name, `${q.name}.dlq`])
        .map((name: string) => `\`${name}\``),
    ];
    expect(cells.filter((cell) => !text.includes(cell))).toEqual([]);
  });

  it("links only to files that exist", () => {
    const dir = path.dirname(path.join(root, runbookPath));
    const links = [...runbook().matchAll(/\]\(([^)\s]+)\)/g)]
      .map((m) => m[1])
      .filter((href) => !/^(https?:|#|mailto:)/.test(href))
      .map((href) => href.split("#")[0]);
    expect(links.length).toBeGreaterThan(5);
    expect(
      links.filter((href) => !fs.existsSync(path.resolve(dir, href))),
    ).toEqual([]);
  });

  it("carries no secret-looking values", () => {
    const text = runbook();
    expect(text).not.toMatch(/[0-9a-f]{32,}/i);
    expect(text).not.toMatch(/PRIVATE KEY/);
    expect(text).not.toMatch(/amqps?:\/\/[^\s:@/]+:[^\s@$]+@/);
    expect(text).not.toMatch(/postgres(?:ql)?:\/\/[^\s:@/]+:[^\s@$]+@/);
  });

  it("is reachable from the Payment README", () => {
    expect(read("services/payment-service/README.md")).toContain(
      "(docs/PAYMENT_RUNBOOK.md)",
    );
  });
});
