// Disposable PAY-02 integration infrastructure; never reads .env or migrates Payment.
// Run after building @lamu/runtime and @lamu/payment.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { createServer } = require("node:net");
const { setTimeout: delay } = require("node:timers/promises");
const { Client } = require("pg");
const { paymentConfig } = require("../services/payment-service/dist/config.js");
const { createPaymentApp } = require("../services/payment-service/dist/app.js");

const prefix = `lamu-pay02-test-${Date.now()}-${randomBytes(4).toString("hex")}`;
let owned = [];
let apps = [];
let secrets = [
  randomBytes(24).toString("hex"),
  randomBytes(24).toString("hex"),
];
let networkCreated = false;
let phase = "creating isolated infrastructure";

function docker(args, timeout = 120000) {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    timeout,
    windowsHide: true,
  });
  // Docker errors may echo command arguments, including temporary credentials.
  if (result.status !== 0) throw new Error(`Docker ${args[0]} failed`);
  return result.stdout.trim();
}

function container(suffix, args, image) {
  const name = `${prefix}-${suffix}`;
  docker(["create", "--name", name, "--network", prefix, ...args, image]);
  owned = [...owned, name];
  docker(["start", name]);
  return name;
}

function port(name, internal) {
  const binding = docker(["port", name, `${internal}/tcp`]);
  assert.match(binding, /^127\.0\.0\.1:\d+$/);
  return Number(binding.split(":").pop());
}

async function freeLoopbackPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const selected = server.address().port;
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  // Docker must bind this exact port or fail; never silently reuse another service.
  return selected;
}

async function request(base, path, status) {
  const response = await fetch(base + path, {
    signal: AbortSignal.timeout(5000),
    headers: { "X-Request-Id": "10000000-0000-4000-8000-000000000002" },
  });
  assert.equal(response.status, status, `${path} HTTP status`);
  const text = await response.text();
  for (const secret of secrets)
    assert.ok(
      !text.includes(secret),
      "HTTP response must not contain credentials",
    );
  const body = JSON.parse(text);
  if (status === 200) assert.deepEqual(body, { status: "OK" });
  else {
    assert.equal(body.error?.code, "SERVICE_UNAVAILABLE");
    assert.equal(body.error?.message, "Payment dependencies unavailable");
    assert.equal(
      body.error?.request_id,
      "10000000-0000-4000-8000-000000000002",
    );
    assert.equal(
      response.headers.get("x-request-id"),
      "10000000-0000-4000-8000-000000000002",
    );
  }
}

async function waitReady(base) {
  const deadline = Date.now() + 90000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      await request(base, "/readyz", 200);
      return;
    } catch (error) {
      lastError = error;
      await delay(500);
    }
  }
  throw new Error("Real PostgreSQL/RabbitMQ readiness did not recover", {
    cause: lastError,
  });
}

async function app(config) {
  const instance = await createPaymentApp(config);
  apps = [...apps, instance];
  await instance.listen(0, "127.0.0.1");
  return `http://127.0.0.1:${instance.getHttpServer().address().port}`;
}

async function assertEmptyDatabase(databaseUrl) {
  const client = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 3000,
    query_timeout: 3000,
  });
  try {
    await client.connect();
    const result = await client.query(
      "SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public'",
    );
    assert.equal(
      result.rows[0].count,
      0,
      "PAY-02 must not create Payment tables",
    );
  } finally {
    await client.end();
  }
}

async function main() {
  docker(["network", "create", prefix]);
  networkCreated = true;
  const databasePort = await freeLoopbackPort();
  const db = container(
    "postgres",
    [
      "--tmpfs",
      "/var/lib/postgresql/data",
      "-e",
      "POSTGRES_DB=payment_test",
      "-e",
      "POSTGRES_USER=payment_test",
      "-e",
      `POSTGRES_PASSWORD=${secrets[0]}`,
      "-p",
      `127.0.0.1:${databasePort}:5432`,
    ],
    "postgres:16-alpine",
  );
  const brokerPort = await freeLoopbackPort();
  const rabbit = container(
    "rabbit",
    [
      "-e",
      "RABBITMQ_DEFAULT_USER=payment_test",
      "-e",
      `RABBITMQ_DEFAULT_PASS=${secrets[1]}`,
      "-p",
      `127.0.0.1:${brokerPort}:5672`,
    ],
    "rabbitmq:4.4.0-management-alpine@sha256:598b474e2511f37a7408f3fa580f002684638f4ad6401395102b51e3209a9a51",
  );
  const config = paymentConfig({
    DATABASE_URL: `postgresql://payment_test:${secrets[0]}@127.0.0.1:${port(db, 5432)}/payment_test`,
    RABBITMQ_URL: `amqp://payment_test:${secrets[1]}@127.0.0.1:${port(rabbit, 5672)}`,
    IDENTITY_URL: "http://127.0.0.1:1",
    PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
    PAYMENT_PROBE_TIMEOUT_MS: "1000",
    RATE_LIMIT_MAX: "100000",
  });
  const base = await app(config);
  phase = "initial real readiness";
  await waitReady(base);
  await request(base, "/healthz", 200);
  await assertEmptyDatabase(config.databaseUrl);
  console.log("PASS real PostgreSQL + RabbitMQ: /readyz 200 and /healthz 200");

  phase = "PostgreSQL outage";
  docker(["stop", "--timeout", "5", db]);
  await request(base, "/readyz", 503);
  await request(base, "/healthz", 200);
  phase = "PostgreSQL restart and port mapping";
  docker(["start", db]);
  assert.equal(
    String(port(db, 5432)),
    new URL(config.databaseUrl).port,
    "PostgreSQL loopback mapping must stay stable across restart",
  );
  phase = "PostgreSQL recovery";
  await waitReady(base);
  console.log("PASS PostgreSQL outage: ready503, health200, recovery ready200");

  phase = "RabbitMQ outage";
  docker(["stop", "--timeout", "5", rabbit]);
  await request(base, "/readyz", 503);
  await request(base, "/healthz", 200);
  phase = "RabbitMQ restart and port mapping";
  docker(["start", rabbit]);
  assert.equal(
    String(port(rabbit, 5672)),
    new URL(config.rabbitUrl).port,
    "RabbitMQ loopback mapping must stay stable across restart",
  );
  phase = "RabbitMQ recovery";
  await waitReady(base);
  console.log("PASS RabbitMQ outage: ready503, health200, recovery ready200");

  const badDatabase = new URL(config.databaseUrl);
  badDatabase.password = randomBytes(24).toString("hex");
  phase = "invalid credentials";
  secrets = [...secrets, badDatabase.password];
  const badDatabaseBase = await app({
    ...config,
    databaseUrl: badDatabase.href,
  });
  await request(badDatabaseBase, "/readyz", 503);
  await request(badDatabaseBase, "/healthz", 200);
  const badBroker = new URL(config.rabbitUrl);
  badBroker.password = randomBytes(24).toString("hex");
  secrets = [...secrets, badBroker.password];
  const badBrokerBase = await app({ ...config, rabbitUrl: badBroker.href });
  await request(badBrokerBase, "/readyz", 503);
  await request(badBrokerBase, "/healthz", 200);
  console.log(
    "PASS invalid DB/broker credentials: sanitized ready503, health200",
  );
  await assertEmptyDatabase(config.databaseUrl);
  console.log(
    "PASS Payment database has zero public tables before/after probes",
  );
}

(async () => {
  try {
    await main();
  } catch (error) {
    // Keep errors synthetic: native driver errors can contain credentials.
    const detail =
      error instanceof assert.AssertionError
        ? error.message.split("\n")[0]
        : error.name;
    console.error(
      `FAIL PAY-02 real infrastructure acceptance: ${phase} (${detail})`,
    );
    process.exitCode = 1;
  } finally {
    let cleanupFailed = false;
    for (const instance of apps.toReversed()) {
      try {
        await instance.close();
      } catch {
        cleanupFailed = true;
      }
    }
    for (const name of owned.toReversed()) {
      try {
        docker(["rm", "--force", "--volumes", name]);
      } catch {
        cleanupFailed = true;
      }
    }
    if (networkCreated) {
      try {
        docker(["network", "rm", prefix]);
      } catch {
        cleanupFailed = true;
      }
    }
    if (cleanupFailed) {
      console.error(
        `FAIL cleanup: inspect owned resources with prefix ${prefix}`,
      );
      process.exitCode = 1;
    } else
      console.log(
        "PASS cleanup: all owned test apps, containers and network removed",
      );
  }
})();
