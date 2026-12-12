// PAY-18 smoke for the Payment image on a dedicated Compose project
// (lamu-pay18-smoke-*). Synthetic secrets only: it never reads .env, never
// touches the demo stack, and removes only its own project's containers,
// network and volumes. Prints one JSON evidence object on success.
const { spawnSync } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const assert = require("node:assert/strict");

// Runs inside the payment-service container (amqplib and RABBITMQ_URL are
// there): one fresh, valid ReservationCreated v1 through the catalog's
// exchange and routing key, with a publisher confirm. argv[1] = message id.
const PUBLISH_RESERVATION = `
const amqp = require("amqplib");
const { randomUUID } = require("node:crypto");
(async () => {
  const id = process.argv[1];
  const now = new Date();
  const event = {
    event_id: id,
    event_type: "ReservationCreated",
    version: 1,
    occurred_at: now.toISOString().replace(/\\.\\d{3}Z$/, "Z"),
    aggregate_type: "reservation",
    aggregate_id: randomUUID(),
    producer: "registration",
    payload: {
      reservation_id: randomUUID(),
      event_id: randomUUID(),
      organization_id: randomUUID(),
      user_id: randomUUID(),
      total_amount: "150000.00",
      currency: "VND",
      expires_at: new Date(now.getTime() + 600000).toISOString().replace(/\\.\\d{3}Z$/, "Z"),
    },
  };
  event.aggregate_id = event.payload.reservation_id;
  const connection = await amqp.connect(process.env.RABBITMQ_URL);
  const channel = await connection.createConfirmChannel();
  channel.publish("luma.registration", "reservation.created.v1",
    Buffer.from(JSON.stringify(event)), {
      persistent: true,
      contentType: "application/json",
      messageId: id,
      type: "ReservationCreated",
      timestamp: Math.floor(now.getTime() / 1000),
      correlationId: "pay18-smoke-" + id,
    });
  await channel.waitForConfirms();
  await connection.close();
})().catch(() => process.exit(1));
`;

const project = "lamu-pay18-smoke-" + Date.now();
const secrets = {
  JWT_SECRET: randomBytes(48).toString("hex"),
  POSTGRES_PASSWORD: randomBytes(24).toString("hex"),
  RABBITMQ_PASSWORD: randomBytes(24).toString("hex"),
  PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
};
const env = {
  ...process.env,
  ...require("./security-test-env.cjs")(),
  ...secrets,
};

function run(args, allowFailure = false) {
  const result = spawnSync("docker", args, {
    env,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  // stderr may echo environment values: never print it.
  if (result.status !== 0 && !allowFailure)
    throw new Error("Docker command failed: " + args.slice(0, 6).join(" "));
  return result.stdout.trim();
}
const compose = (more, allowFailure) =>
  run(
    [
      "compose",
      "--env-file",
      ".env.example",
      "-p",
      project,
      "--profile",
      "payment",
      ...more,
    ],
    allowFailure,
  );
const containers = () =>
  compose(["ps", "-a", "--format", "json"])
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const logs = (service) =>
  compose(["logs", "--no-color", "--no-log-prefix", service])
    .split(/\r?\n/)
    .filter(Boolean);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
async function eventually(probe, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("Smoke condition timed out");
    await wait(500);
  }
}
const json = (lines) =>
  lines.map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new Error("Non-JSON log line from Payment");
    }
  });

(async () => {
  const evidence = { project };
  try {
    compose([
      "up",
      "--build",
      "-d",
      "--wait",
      "--wait-timeout",
      "300",
      "payment-service",
      "payment-worker",
    ]);

    const all = containers();
    const payment = all.filter((c) => c.Service.startsWith("payment-"));
    evidence.containers = payment.map((c) => ({
      service: c.Service,
      state: c.State,
      health: c.Health || null,
      exit_code: c.ExitCode,
      published: (c.Publishers || []).filter((p) => p.PublishedPort),
    }));
    for (const c of payment)
      assert.deepEqual(
        (c.Publishers || []).filter((p) => p.PublishedPort),
        [],
        c.Service + " publishes a host port",
      );
    const migrate = payment.find((c) => c.Service === "payment-migrate");
    assert.equal(migrate.State, "exited");
    assert.equal(migrate.ExitCode, 0);
    assert.equal(
      payment.find((c) => c.Service === "payment-service").Health,
      "healthy",
    );

    const probe = compose([
      "exec",
      "-T",
      "payment-service",
      "node",
      "-e",
      "Promise.all(['/healthz','/readyz'].map(p=>fetch('http://localhost:8080'+p).then(r=>r.status))).then(s=>console.log(s.join(' ')))",
    ]);
    evidence.probes_inside_network = probe;
    assert.equal(probe, "200 200");

    const readyLines = await eventually(() => {
      const ready = json(logs("payment-worker")).filter(
        (l) => l.event === "worker_ready",
      );
      return ready.length === 1 ? ready : null;
    }, 60000);
    evidence.worker_ready = readyLines[0];
    assert.equal(readyLines[0].service, "payment-worker");

    const httpLines = json(logs("payment-service"));
    const requests = httpLines.filter((l) => l.request_id);
    assert.ok(requests.length >= 2, "HTTP_LOG request lines missing");
    evidence.http_log_sample = requests[0];

    const id = compose(["ps", "-a", "-q", "payment-worker"]);
    const started = Date.now();
    compose(["stop", "-t", "40", "payment-worker"]);
    evidence.worker_stop_ms = Date.now() - started;
    evidence.worker_exit_code = Number(
      run(["inspect", "--format", "{{.State.ExitCode}}", id]),
    );
    assert.equal(evidence.worker_exit_code, 0, "worker did not drain cleanly");
    assert.ok(evidence.worker_stop_ms < 40000, "worker needed SIGKILL");

    // TC-PAY-46 recovery: work published while the worker is down waits in
    // the durable queue and is processed once the worker is back.
    const messageId = randomUUID();
    compose([
      "exec",
      "-T",
      "payment-service",
      "node",
      "-e",
      PUBLISH_RESERVATION,
      messageId,
    ]);
    evidence.pending_while_stopped = { message_id: messageId };
    const paymentFor = () =>
      compose([
        "exec",
        "-T",
        "payment-db",
        "sh",
        "-c",
        'psql -U "$POSTGRES_USER" -d payment_db -tAc "SELECT status FROM payments WHERE origin_message_id = \'' +
          messageId +
          "'\"",
      ]);
    assert.equal(paymentFor(), "", "payment created while worker was down");

    compose(["start", "payment-worker"]);
    await eventually(
      () =>
        json(logs("payment-worker")).filter((l) => l.event === "worker_ready")
          .length === 2,
      60000,
    );
    evidence.worker_restarted = true;
    evidence.pending_while_stopped.payment_status_after_restart =
      await eventually(() => paymentFor() || null, 60000);

    const everything = [
      ...logs("payment-migrate"),
      ...logs("payment-service"),
      ...logs("payment-worker"),
    ].join("\n");
    for (const [name, value] of Object.entries(secrets))
      assert.ok(!everything.includes(value), name + " leaked into logs");
    evidence.secrets_in_logs = 0;

    console.log(JSON.stringify({ result: "PASS", ...evidence }, null, 2));
  } catch (error) {
    console.log(
      JSON.stringify({
        result: "FAIL",
        step_error: error.message,
        ...evidence,
      }),
    );
    process.exitCode = 1;
  } finally {
    // Dedicated project only: its containers, network and its own volumes.
    compose(["down", "--remove-orphans", "--timeout", "40"], true);
    const volumes = run(
      [
        "volume",
        "ls",
        "-q",
        "--filter",
        "label=com.docker.compose.project=" + project,
      ],
      true,
    )
      .split(/\r?\n/)
      .filter(Boolean);
    if (volumes.length) run(["volume", "rm", ...volumes], true);
  }
})();
