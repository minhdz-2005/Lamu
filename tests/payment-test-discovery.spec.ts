// PAY-19 / TC-PAY-45 (toolchain): the Payment gates list their specs by hand,
// so a new spec could silently run only in the root suite. These checks keep
// every Payment spec inside the gates that measure Payment coverage.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const root = path.resolve(__dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const paymentSpecs = fs
  .readdirSync(path.join(root, "tests"))
  .filter((name) => /^payment-.+\.spec\.(ts|cjs)$/.test(name))
  .map((name) => `tests/${name}`)
  .sort();
const listed = (runner: string) =>
  [...read(runner).matchAll(/"(tests\/[^"]+\.spec\.(?:ts|cjs))"/g)].map(
    (match) => match[1],
  );
const duplicates = (items: string[]) =>
  items.filter((item, index) => items.indexOf(item) !== index);
// Specs that start their own RabbitMQ; the DB gate provisions PostgreSQL only.
const needsBroker = (spec: string) => /-broker\.spec\.ts$/.test(spec);

describe("PAY-19 Payment test discovery and coverage gates (TC-PAY-45)", () => {
  it("finds the Payment specs on disk", () => {
    expect(paymentSpecs.length).toBeGreaterThan(40);
    expect(paymentSpecs).toContain("tests/payment-test-discovery.spec.ts");
  });

  it.each([
    "scripts/test-payment-checkout.cjs",
    "scripts/test-payment-db.cjs",
    "scripts/test-payment-messaging.cjs",
  ])("%s lists only existing specs, each once", (runner) => {
    const specs = listed(runner);
    expect(specs.length).toBeGreaterThan(0);
    expect(duplicates(specs)).toEqual([]);
    expect(
      specs.filter((spec) => !fs.existsSync(path.join(root, spec))),
    ).toEqual([]);
  });

  it("runs every Payment spec in test:payment:checkout", () => {
    const specs = new Set(listed("scripts/test-payment-checkout.cjs"));
    expect(paymentSpecs.filter((spec) => !specs.has(spec))).toEqual([]);
  });

  it("runs every Payment spec that needs no broker in test:payment:db", () => {
    const specs = new Set(listed("scripts/test-payment-db.cjs"));
    expect(
      paymentSpecs.filter((spec) => !needsBroker(spec) && !specs.has(spec)),
    ).toEqual([]);
  });

  it.each(["scripts/test-payment-checkout.cjs", "scripts/test-payment-db.cjs"])(
    "%s measures coverage over all Payment sources",
    (runner) => {
      const text = read(runner);
      expect(text).toContain('"--coverage"');
      const patterns = [...text.matchAll(/--collectCoverageFrom=([^"]+)"/g)]
        .map((match) => match[1])
        .sort();
      expect(patterns).toEqual([
        "!**/generated/**",
        "!**/main.ts",
        "services/payment-service/src/**/*.ts",
      ]);
    },
  );

  it("keeps the 80% thresholds for Payment and the whole repository", () => {
    // jest.config.cjs is CommonJS, so it is read as Jest itself reads it.
    const config = require(path.join(root, "jest.config.cjs")) as {
      coverageThreshold: Record<string, Record<string, number>>;
    };
    const floor = { branches: 80, functions: 80, lines: 80, statements: 80 };
    for (const key of ["global", "./services/payment-service/src/"]) {
      const threshold = config.coverageThreshold[key];
      expect(threshold).toBeDefined();
      for (const [metric, value] of Object.entries(floor))
        expect(threshold[metric]).toBeGreaterThanOrEqual(value);
    }
  });

  it("lets Jest discover every Payment spec (jest --listTests)", () => {
    const result = spawnSync(
      process.execPath,
      [path.join(root, "node_modules/jest/bin/jest.js"), "--listTests"],
      { cwd: root, encoding: "utf8", windowsHide: true },
    );
    expect(result.status).toBe(0);
    const found = new Set(
      result.stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((file) =>
          path.relative(root, file.trim()).split(path.sep).join("/"),
        ),
    );
    expect(paymentSpecs.filter((spec) => !found.has(spec))).toEqual([]);
  }, 60000);
});
