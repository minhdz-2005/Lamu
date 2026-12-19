// The shared runner provisions an owned PostgreSQL; broker specs own RabbitMQ.
// No .env, shared database, demo broker, or external SMTP is used.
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
run("scripts/test-db.cjs", [
  "--coverage",
  "--coverageDirectory=coverage/payment-checkout",
  "--collectCoverageFrom=services/payment-service/src/**/*.ts",
  "--collectCoverageFrom=!**/main.ts",
  "--collectCoverageFrom=!**/generated/**",
  "--runTestsByPath",
  "tests/payment-test-discovery.spec.ts",
  "tests/payment-runtime-contracts.spec.ts",
  "tests/payment-runbook.spec.ts",
  "tests/payment-demo-lib.spec.ts",
  "tests/payment-config.spec.ts",
  "tests/payment-logging.spec.ts",
  "tests/payment-compose.spec.ts",
  "tests/payment-bootstrap.spec.ts",
  "tests/payment-readiness.spec.ts",
  "tests/payment-startup.spec.cjs",
  "tests/payment-database.spec.ts",
  "tests/payment-migrations.spec.ts",
  "tests/payment-event-contracts.spec.ts",
  "tests/payment-consumer.spec.ts",
  "tests/payment-topology.spec.ts",
  "tests/payment-create.spec.ts",
  "tests/payment-create-db.spec.ts",
  "tests/payment-lifecycle.spec.ts",
  "tests/payment-lifecycle-db.spec.ts",
  "tests/payment-settlement.spec.ts",
  "tests/payment-settlement-db.spec.ts",
  "tests/payment-mock-settlement-worker.spec.ts",
  "tests/payment-outbox-db.spec.ts",
  "tests/payment-outbox-relay.spec.ts",
  "tests/payment-simulate-hmac.spec.ts",
  "tests/payment-simulate.spec.ts",
  "tests/payment-simulate-db.spec.ts",
  "tests/payment-simulate-http.spec.ts",
  "tests/payment-simulate-exposure.spec.ts",
  "tests/payment-lookup.spec.ts",
  "tests/payment-lookup-http.spec.ts",
  "tests/payment-refund.spec.ts",
  "tests/payment-refund-db.spec.ts",
  "tests/payment-identity-client.spec.ts",
  "tests/payment-refund-http.spec.ts",
  "tests/payment-cancel.spec.ts",
  "tests/payment-cancel-db.spec.ts",
  "tests/payment-dlq-replay.spec.ts",
  "tests/payment-no-requeue.spec.ts",
  "tests/payment-checkout-worker.spec.ts",
  "tests/payment-sepay-domain.spec.ts",
  "tests/payment-sepay-db.spec.ts",
  "tests/payment-sepay-reconciler.spec.ts",
  "tests/payment-sepay-http.spec.ts",
  "tests/payment-sepay-cancel.spec.ts",
  "tests/payment-sepay-cancel-http.spec.ts",
  "tests/payment-refund-confirm-http.spec.ts",
  "tests/payment-worker-process.spec.ts",
  "tests/payment-checkout-startup.spec.cjs",
  "tests/payment-broker.spec.ts",
  "tests/payment-checkout-broker.spec.ts",
  "tests/payment-outbox-broker.spec.ts",
  "tests/payment-gaps-broker.spec.ts",
  "tests/payment-dlq-replay-broker.spec.ts",
]);
