// PAY-04 tests own their disposable RabbitMQ; no .env or existing broker is used.
const { spawnSync } = require("node:child_process");
const { runNpm } = require("./npm-cli.cjs");

function run(entry, args) {
  const result = spawnSync(process.execPath, [entry, ...args], {
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
function npm(args) {
  const result = runNpm(args, { stdio: "inherit", windowsHide: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

npm(["run", "build", "-w", "@lamu/runtime"]);
npm(["run", "build", "-w", "@lamu/payment"]);
run("node_modules/jest/bin/jest.js", [
  "--runInBand",
  "--coverage",
  "--collectCoverageFrom=services/payment-service/src/messaging/**/*.ts",
  "--coverageDirectory=coverage/payment-messaging",
  "tests/payment-event-contracts.spec.ts",
  "tests/payment-consumer.spec.ts",
  "tests/payment-topology.spec.ts",
  "tests/payment-broker.spec.ts",
  "tests/payment-checkout-worker.spec.ts",
  "tests/payment-worker-process.spec.ts",
  "tests/payment-checkout-startup.spec.cjs",
]);
