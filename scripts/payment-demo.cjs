// PAY-21 acceptance demo for Payment on a dedicated Compose project
// (lamu-pay21-demo-*): mock success, simulated failure, refund without
// Identity, event cancellation refund, and a DB outage that sends a message
// to the DLQ followed by a manual replay. Synthetic secrets only: it never
// reads .env, never touches the demo stack, and removes only its own
// project's containers, network and volumes. Prints one JSON evidence object.
const { spawnSync } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const assert = require("node:assert/strict");
const demo = require("./payment-demo-lib.cjs");

// Runs inside the payment-service container, which has amqplib and
// RABBITMQ_URL. argv: command, then JSON arguments. Prints JSON only.
const AMQP_TOOL = `
const amqp = require("amqplib");
const [command, arg] = process.argv.slice(1);
const OBSERVER = "pay21.demo.observer";
const KEYS = ["payment.succeeded.v1", "payment.failed.v1", "refund.completed.v1"];
(async () => {
  const connection = await amqp.connect(process.env.RABBITMQ_URL);
  try {
    const channel = await connection.createConfirmChannel();
    if (command === "publish") {
      const p = JSON.parse(arg);
      channel.publish(p.exchange, p.routingKey, Buffer.from(p.content), p.options);
      await channel.waitForConfirms();
      console.log(JSON.stringify({ published: p.options.messageId }));
    } else if (command === "observe") {
      await channel.assertQueue(OBSERVER, { durable: true, autoDelete: false });
      for (const key of KEYS) await channel.bindQueue(OBSERVER, "luma.payment", key);
      console.log(JSON.stringify({ observer: OBSERVER }));
    } else if (command === "observed") {
      const seen = [];
      for (;;) {
        const m = await channel.get(OBSERVER, { noAck: true });
        if (!m) break;
        const body = JSON.parse(m.content.toString());
        seen.push({ type: m.properties.type, routing_key: m.fields.routingKey,
          event_id: body.event_id, payment_id: body.payload.payment_id,
          amount: body.payload.amount ?? null});
      }
      console.log(JSON.stringify(seen));
    } else if (command === "count") {
      const q = await channel.checkQueue(arg);
      console.log(JSON.stringify({ queue: arg, messages: q.messageCount }));
    } else throw new Error("unknown command");
  } finally {
    await connection.close();
  }
})().catch(() => process.exit(1));
`;

// Runs inside the payment-service container. argv: method, path, headers
// JSON, body JSON (or ""). Prints {status, body}.
const HTTP_TOOL = `
const [method, path, headers, body] = process.argv.slice(1);
fetch("http://localhost:8080" + path, {
  method,
  headers: { "content-type": "application/json", ...JSON.parse(headers) },
  body: body ? body : undefined,
}).then(async (r) => {
  const text = await r.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch {}
  console.log(JSON.stringify({ status: r.status, body: parsed }));
}).catch(() => process.exit(1));
`;

const project = "lamu-pay21-demo-" + Date.now();
const secrets = {
  JWT_SECRET: randomBytes(48).toString("hex"),
  POSTGRES_PASSWORD: randomBytes(24).toString("hex"),
  RABBITMQ_PASSWORD: randomBytes(24).toString("hex"),
  PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
};
const MOCK_DELAY_SECONDS = 20;
const env = {
  ...process.env,
  ...require("./security-test-env.cjs")(),
  ...secrets,
  PAYMENT_MOCK_DELAY_SECONDS: String(MOCK_DELAY_SECONDS),
  RESERVATION_HOLD_TTL_SECONDS: "120",
  // Random loopback port: never collides with a running demo stack.
  RABBITMQ_MANAGEMENT_PORT: "0",
};

function run(args, allowFailure = false) {
  const result = spawnSync("docker", args, {
    env,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  // stderr may echo environment values: only error lines, secrets masked.
  if (result.status !== 0 && !allowFailure) {
    const hint = demo.redact(
      String(result.stderr || result.error?.message || "")
        .split(/\r?\n/)
        .filter((line) => /error|fail|unhealthy|denied|invalid/i.test(line))
        .slice(-3)
        .join(" | "),
      secrets,
    );
    const at = args.indexOf("--profile");
    const verb = at >= 0 ? args[at + 2] : args[0];
    throw new Error(`Docker ${verb} failed (${result.status}): ${hint}`);
  }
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
const inService = (code, ...args) =>
  JSON.parse(
    compose(["exec", "-T", "payment-service", "node", "-e", code, ...args]),
  );
const amqpTool = (command, arg = "") => inService(AMQP_TOOL, command, arg);
const http = (method, path, headers = {}, body = "") =>
  inService(HTTP_TOOL, method, path, JSON.stringify(headers), body);
const publish = (event, correlationId) =>
  amqpTool("publish", JSON.stringify(demo.publication(event, correlationId)));
const byReservation = (event) =>
  http(
    "GET",
    "/internal/payments/by-reservation/" + event.payload.reservation_id,
  );
const logs = (service) =>
  compose(["logs", "--no-color", "--no-log-prefix", service])
    .split(/\r?\n/)
    .filter(Boolean);
const json = (lines) =>
  lines.map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new Error("Non-JSON log line from Payment");
    }
  });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
async function eventually(what, probe, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("Timed out: " + what);
    await wait(1000);
  }
}
const pick = (response) => ({
  status: response.status,
  payment_status: response.body?.status ?? null,
  refunded_amount: response.body?.refunded_amount ?? null,
  error_code: response.body?.error?.code ?? null,
});

(async () => {
  const evidence = { project, mock_delay_seconds: MOCK_DELAY_SECONDS };
  let step = "start";
  try {
    step = "up";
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
    await eventually(
      "worker_ready",
      () =>
        json(logs("payment-worker")).some((l) => l.event === "worker_ready"),
      60000,
    );
    step = "observer";
    amqpTool("observe");
    const eventId = randomUUID();
    const organizationId = randomUUID();

    step = "A mock success";
    const a = demo.reservationCreated({ eventId, organizationId });
    publish(a, "pay21-demo-a");
    const aPending = await eventually(
      "payment A",
      () => {
        const r = byReservation(a);
        return r.status === 200 ? r : null;
      },
      60000,
    );
    const paymentA = aPending.body.payment_id;
    const aDone = await eventually(
      "payment A settled",
      () => {
        const r = byReservation(a);
        return r.body.status !== "PENDING" ? r : null;
      },
      MOCK_DELAY_SECONDS * 1000 + 60000,
    );
    assert.equal(aPending.body.status, "PENDING");
    assert.equal(aDone.body.status, "SUCCEEDED");
    evidence.a_mock_success = {
      payment_id: paymentA,
      first_seen: aPending.body.status,
      settled: aDone.body.status,
      amount: aDone.body.amount,
    };

    step = "B simulate failure";
    const b = demo.reservationCreated({});
    publish(b, "pay21-demo-b");
    const bPending = await eventually(
      "payment B",
      () => {
        const r = byReservation(b);
        return r.status === 200 ? r : null;
      },
      60000,
    );
    const paymentB = bPending.body.payment_id;
    const simulate = (headers) =>
      http(
        "POST",
        `/internal/payments/${paymentB}/simulate`,
        headers,
        JSON.stringify({ outcome: "FAILURE" }),
      );
    const signed = () =>
      demo.simulateHeaders(
        secrets.PAYMENT_SIMULATE_HMAC_SECRET,
        paymentB,
        "FAILURE",
        Math.floor(Date.now() / 1000),
      );
    const tampered = { ...signed() };
    tampered["x-lamu-signature"] =
      tampered["x-lamu-signature"].slice(0, -1) +
      (tampered["x-lamu-signature"].endsWith("0") ? "1" : "0");
    const badSignature = simulate(tampered);
    const afterBad = byReservation(b);
    const first = simulate(signed());
    const repeat = simulate(signed());
    assert.equal(bPending.body.status, "PENDING");
    assert.equal(badSignature.status, 401);
    assert.equal(afterBad.body.status, "PENDING");
    assert.equal(first.status, 200);
    assert.equal(first.body.status, "FAILED");
    assert.equal(repeat.status, 409);
    evidence.b_simulate_failure = {
      payment_id: paymentB,
      tampered_signature: pick(badSignature),
      status_after_tampered: afterBad.body.status,
      signed_failure: {
        status: first.status,
        payment_status: first.body.status,
      },
      repeat: pick(repeat),
    };

    step = "refund without Identity";
    const refund = http(
      "POST",
      `/internal/payments/${paymentA}/refund`,
      { "x-user-id": randomUUID() },
      "{}",
    );
    const aAfterRefund = byReservation(a);
    assert.equal(refund.status, 502);
    assert.equal(refund.body.error.code, "UPSTREAM_UNAVAILABLE");
    assert.equal(aAfterRefund.body.refunded_amount, "0.00");
    evidence.refund_without_identity = {
      ...pick(refund),
      refunded_amount_after: aAfterRefund.body.refunded_amount,
    };

    step = "event cancellation";
    publish(
      demo.eventCancelled({ eventId, organizationId }),
      "pay21-demo-cancel",
    );
    const aRefunded = await eventually(
      "cancellation refund",
      () => {
        const r = byReservation(a);
        return r.body.refunded_amount === r.body.amount ? r : null;
      },
      60000,
    );
    evidence.event_cancelled_refund = {
      payment_id: paymentA,
      status: aRefunded.body.status,
      amount: aRefunded.body.amount,
      refunded_amount: aRefunded.body.refunded_amount,
    };

    step = "observed events";
    const observed = await eventually(
      "relayed events",
      () => {
        const seen = amqpTool("observed");
        evidence.observed_events = (evidence.observed_events || []).concat(
          seen,
        );
        const types = evidence.observed_events.map((e) => e.type);
        return types.includes("PaymentSucceeded") &&
          types.includes("PaymentFailed") &&
          types.includes("RefundCompleted")
          ? evidence.observed_events
          : null;
      },
      30000,
    );
    const ofType = (type) => observed.filter((e) => e.type === type);
    assert.deepEqual(
      ofType("PaymentSucceeded").map((e) => e.payment_id),
      [paymentA],
    );
    assert.deepEqual(
      ofType("PaymentFailed").map((e) => e.payment_id),
      [paymentB],
    );
    assert.deepEqual(
      ofType("RefundCompleted").map((e) => e.payment_id),
      [paymentA],
    );

    step = "DB outage to DLQ";
    compose(["stop", "payment-db"]);
    const readyDown = http("GET", "/readyz");
    assert.equal(readyDown.status, 503);
    const c = demo.reservationCreated({});
    publish(c, "pay21-demo-c");
    await eventually(
      "message C in DLQ",
      () => amqpTool("count", "payment.checkout.dlq").messages === 1,
      90000,
    );
    const rejected = json(logs("payment-worker")).filter(
      (l) => l.event === "consumer_failure" && l.kind === "rejected",
    );
    assert.deepEqual(
      rejected.map((l) => [l.message_id, l.correlation_id]),
      [[c.event_id, "pay21-demo-c"]],
    );
    compose(["start", "payment-db"]);
    await eventually(
      "readyz",
      () => http("GET", "/readyz").status === 200,
      90000,
    );
    const replay = JSON.parse(
      compose([
        "exec",
        "-T",
        "payment-worker",
        "node",
        "services/payment-service/dist/messaging/dlq-replay.main.js",
        "--queue",
        "payment.checkout",
        "--count",
        "1",
      ]),
    );
    assert.equal(replay.stopped, "DONE");
    assert.deepEqual(replay.message_ids, [c.event_id]);
    const cPayment = await eventually(
      "payment C after replay",
      () => {
        const r = byReservation(c);
        return r.status === 200 ? r : null;
      },
      60000,
    );
    assert.equal(amqpTool("count", "payment.checkout.dlq").messages, 0);
    evidence.dlq_replay = {
      readyz_while_db_down: readyDown.status,
      dead_lettered: { message_id: c.event_id, logged: rejected[0] },
      replay,
      payment_status_after_replay: cPayment.body.status,
    };

    step = "logs";
    const all = [
      ...logs("payment-migrate"),
      ...logs("payment-service"),
      ...logs("payment-worker"),
    ];
    json([...logs("payment-service"), ...logs("payment-worker")]);
    assert.deepEqual(demo.secretsIn(all.join("\n"), secrets), []);
    evidence.logs = { json_only: true, secrets_in_logs: 0 };

    console.log(JSON.stringify({ result: "PASS", ...evidence }, null, 2));
  } catch (error) {
    console.log(
      JSON.stringify({
        result: "FAIL",
        step,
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
