// Owned disposable PostgreSQL only; never loads .env or targets demo/service databases.
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { dirname, join } = require("node:path");
const { Client } = require("pg");
const name =
  "lamu-pay03-test-" + Date.now() + "-" + randomBytes(4).toString("hex");
const npmCli = join(
  dirname(process.execPath),
  "node_modules/npm/bin/npm-cli.js",
);
let owned = false;
function docker(args) {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    timeout: 120000,
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error("Docker " + args[0] + " failed");
  return result.stdout.trim();
}
function run(args, env) {
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    env,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.status !== 0)
    throw new Error("Payment database verification command failed");
}
async function ready(url) {
  for (let i = 0; i < 60; i++) {
    const client = new Client({
      connectionString: url,
      connectionTimeoutMillis: 1000,
    });
    let connected = false;
    try {
      await client.connect();
      await client.query("SELECT 1");
      connected = true;
    } catch (error) {
      if (i === 59) throw new Error("Disposable PostgreSQL readiness failed");
    } finally {
      await client.end();
    }
    if (connected) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
async function main() {
  const password = randomBytes(24).toString("hex");
  docker([
    "create",
    "--name",
    name,
    "--tmpfs",
    "/var/lib/postgresql/data",
    "-e",
    "POSTGRES_DB=payment_test",
    "-e",
    "POSTGRES_USER=payment_test",
    "-e",
    "POSTGRES_PASSWORD=" + password,
    "-p",
    "127.0.0.1::5432",
    "postgres:16-alpine",
  ]);
  owned = true;
  docker(["start", name]);
  const port = docker(["port", name, "5432/tcp"]).split(":").pop();
  const env = {
    ...process.env,
    DATABASE_URL: `postgresql://payment_test:${password}@127.0.0.1:${port}/payment_test`,
  };
  await ready(env.DATABASE_URL);
  if (!process.argv.includes("--red")) {
    run(["run", "db:validate", "-w", "@lamu/payment"], env);
    run(["run", "build", "-w", "@lamu/runtime"], env);
    run(["run", "build", "-w", "@lamu/payment"], env);
  }
  const tests = [
    "tests/payment-database.spec.ts",
    "tests/payment-migrations.spec.ts",
  ];
  if (!process.argv.includes("--red"))
    tests.push(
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
    );
  const args = ["test", "--", "--runTestsByPath", ...tests];
  if (!process.argv.includes("--red"))
    args.push(
      "--coverage",
      "--collectCoverageFrom=services/payment-service/src/**/*.ts",
      "--collectCoverageFrom=!**/main.ts",
      "--collectCoverageFrom=!**/generated/**",
    );
  run(args, env);
}
(async () => {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    if (owned) {
      try {
        docker(["rm", "--force", "--volumes", name]);
        console.log("Removed owned Payment test PostgreSQL");
      } catch {
        console.error("Cleanup failed for " + name);
        process.exitCode = 1;
      }
    }
  }
})();
