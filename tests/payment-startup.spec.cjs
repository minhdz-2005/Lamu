const { spawn, spawnSync } = require("node:child_process");
const { createServer } = require("node:net");
const { randomBytes } = require("node:crypto");
const { resolve } = require("node:path");
const main = resolve("services/payment-service/dist/main.js");
const environment = () => ({
  ...process.env,
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:1/payment_test",
  RABBITMQ_URL: "amqp://fixture:fixture@127.0.0.1:1",
  IDENTITY_URL: "http://127.0.0.1:1",
  PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(48).toString("hex"),
  PAYMENT_PROVIDER_MODE: "mock",
  PAYMENT_MOCK_DELAY_SECONDS: "5",
  RESERVATION_HOLD_TTL_SECONDS: "120",
  PAYMENT_PROBE_TIMEOUT_MS: "100",
  RATE_LIMIT_MAX: "100",
  AUTH_RATE_LIMIT_MAX: "20",
  HTTP_LOG: "1",
});
describe("PAY-02 compiled production entrypoint", () => {
  it("fails invalid config with sanitized stderr and a nonzero exit", () => {
    const result = spawnSync(process.execPath, [main], {
      env: { ...environment(), PAYMENT_SIMULATE_HMAC_SECRET: "" },
      encoding: "utf8",
      timeout: 10000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Payment startup failed");
    expect(result.stderr).not.toMatch(/postgresql:|amqp:|fixture|Error:| at /);
  });
  it("serves real HTTP without dependencies and exits when stopped", async () => {
    const reservation = createServer();
    await new Promise((r) => reservation.listen(0, "127.0.0.1", r));
    const port = reservation.address().port;
    await new Promise((r) => reservation.close(r));
    const env = { ...environment(), PORT: String(port) };
    const child = spawn(process.execPath, [main], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const exited = new Promise((resolve) =>
      child.once("exit", (code, signal) => resolve({ code, signal })),
    );
    try {
      const deadline = Date.now() + 10000;
      let available = false;
      while (Date.now() < deadline) {
        if (child.exitCode !== null)
          throw new Error("Child exited before healthcheck");
        try {
          const response = await fetch(`http://127.0.0.1:${port}/healthz`, {
            signal: AbortSignal.timeout(500),
          });
          if (response.ok) {
            available = true;
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 30));
      }
      expect(available).toBe(true);
      const response = await fetch(`http://127.0.0.1:${port}/readyz`, {
        signal: AbortSignal.timeout(3000),
      });
      expect(response.status).toBe(503);
      expect((await response.json()).error.code).toBe("SERVICE_UNAVAILABLE");
      expect(stdout).toContain('"request_id"');
      expect(stdout + stderr).not.toContain(env.PAYMENT_SIMULATE_HMAC_SECRET);
    } finally {
      child.kill("SIGTERM");
      await exited;
    }
  });
});
