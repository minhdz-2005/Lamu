import { paymentConfig } from "../services/payment-service/src/config";

export const paymentEnvironment = () => ({
  DATABASE_URL:
    "postgresql://probe:fixture-password@127.0.0.1:5432/payment_test",
  RABBITMQ_URL: "amqp://probe:fixture-password@127.0.0.1:5672",
  IDENTITY_URL: "http://identity-service:8080",
  PAYMENT_SIMULATE_HMAC_SECRET: "fixture-payment-hmac-".repeat(3),
});

describe("PAY-02 Payment configuration", () => {
  it("validates independently from JWT and keeps safe defaults", () => {
    const env = paymentEnvironment();
    const before = { ...env };
    const config = paymentConfig(env);
    expect(config).toMatchObject({
      port: 8080,
      probeTimeoutMs: 3000,
      identityTimeoutMs: 3000,
      rateLimit: 100,
      authRateLimit: 20,
      providerMode: "mock",
      mockDelaySeconds: 5,
      holdTtlSeconds: 120,
    });
    expect(env).toEqual(before);
    expect(Object.isFrozen(config)).toBe(true);
    expect(config).not.toHaveProperty("secret");
  });
  it.each([
    ["DATABASE_URL", ""],
    ["DATABASE_URL", "postgresql://localhost"],
    ["DATABASE_URL", "https://host/db"],
    ["DATABASE_URL", "postgresql://host/db#secret"],
    ["RABBITMQ_URL", ""],
    ["RABBITMQ_URL", "http://host"],
    ["RABBITMQ_URL", "amqp://host#secret"],
    ["IDENTITY_URL", ""],
    ["IDENTITY_URL", "http://user:password@host"],
    ["IDENTITY_URL", "http://host?token=secret"],
    ["PAYMENT_SIMULATE_HMAC_SECRET", "short"],
    ["PAYMENT_SIMULATE_HMAC_SECRET", "change_me".repeat(8)],
    ["PORT", "999999999999999999999999"],
    ["PORT", "0"],
    ["PORT", "65536"],
    ["PORT", "3.5"],
    ["PAYMENT_PROBE_TIMEOUT_MS", "0"],
    ["PAYMENT_PROBE_TIMEOUT_MS", "60001"],
    ["PAYMENT_IDENTITY_TIMEOUT_MS", "0"],
    ["PAYMENT_IDENTITY_TIMEOUT_MS", "60001"],
    ["PAYMENT_IDENTITY_TIMEOUT_MS", "1.5"],
    ["RATE_LIMIT_MAX", "-1"],
    ["AUTH_RATE_LIMIT_MAX", "no"],
    ["PAYMENT_PROVIDER_MODE", "stripe"],
    ["PAYMENT_MOCK_DELAY_SECONDS", "120"],
    ["RESERVATION_HOLD_TTL_SECONDS", "0"],
  ])("rejects invalid %s without exposing its value", (name, value) => {
    expect(() =>
      paymentConfig({ ...paymentEnvironment(), [name]: value }),
    ).toThrow(`Invalid ${name}`);
  });
  it("accepts explicit manual mode, TLS endpoints and bounded settings", () => {
    expect(
      paymentConfig({
        ...paymentEnvironment(),
        PORT: "8081",
        DATABASE_URL: "postgresql://host/payment",
        RABBITMQ_URL: "amqps://host/%2F",
        IDENTITY_URL: "https://identity.example",
        PAYMENT_PROVIDER_MODE: "manual",
        PAYMENT_PROBE_TIMEOUT_MS: "50",
        PAYMENT_IDENTITY_TIMEOUT_MS: "250",
        RATE_LIMIT_MAX: "10",
      }),
    ).toMatchObject({
      port: 8081,
      providerMode: "manual",
      probeTimeoutMs: 50,
      identityTimeoutMs: 250,
      rateLimit: 10,
    });
  });
});
