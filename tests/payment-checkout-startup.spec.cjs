const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { resolve } = require("node:path");
const main = resolve("services/payment-service/dist/messaging/worker.main.js");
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
});

describe("PAY-05 compiled checkout entrypoint", () => {
  it.each(["invalid-config", "unavailable-db"])(
    "fails %s with sanitized stderr and a nonzero exit",
    (failure) => {
      const env = environment();
      if (failure === "invalid-config") env.PAYMENT_SIMULATE_HMAC_SECRET = "";
      const result = spawnSync(process.execPath, [main], {
        env,
        encoding: "utf8",
        timeout: 10000,
        windowsHide: true,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Payment checkout worker startup failed");
      expect(result.stderr).not.toMatch(
        /postgresql:|amqp:|fixture|Error:| at /,
      );
      expect(result.stdout).not.toContain("Payment checkout worker ready");
    },
  );
});
