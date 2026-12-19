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

// PAY-23 / ADR-0012 DEC-34: SePay sandbox, never production.
describe("PAY-23 SePay sandbox configuration", () => {
  const sepayEnvironment = () => ({
    ...paymentEnvironment(),
    PAYMENT_PROVIDER_MODE: "sepay_sandbox",
    SEPAY_MERCHANT_ID: "SP-TEST-NT1234",
    SEPAY_SECRET_KEY: "spsk_test_" + "f".repeat(32),
    SEPAY_RETURN_URL: "http://localhost:3000/payments/return",
  });
  it("defaults to the sandbox hosts and bank transfer", () => {
    const config = paymentConfig(sepayEnvironment());
    expect(config.providerMode).toBe("sepay_sandbox");
    expect(config.sepay).toEqual({
      merchantId: "SP-TEST-NT1234",
      secretKey: "spsk_test_" + "f".repeat(32),
      checkoutUrl: "https://pay-sandbox.sepay.vn/v1/checkout/init",
      apiUrl: "https://pgapi-sandbox.sepay.vn",
      returnUrl: "http://localhost:3000/payments/return",
      paymentMethod: "BANK_TRANSFER",
      pollIntervalSeconds: 5,
      timeoutMs: 5000,
    });
    expect(Object.isFrozen(config.sepay)).toBe(true);
  });
  it("has no SePay settings outside sepay_sandbox", () => {
    expect(paymentConfig(paymentEnvironment()).sepay).toBeNull();
    // A leftover key in mock mode is ignored, not validated or kept.
    expect(
      paymentConfig({ ...paymentEnvironment(), SEPAY_SECRET_KEY: "x" }).sepay,
    ).toBeNull();
  });
  it.each([
    ["SEPAY_MERCHANT_ID", ""],
    ["SEPAY_MERCHANT_ID", "bad id"],
    ["SEPAY_SECRET_KEY", ""],
    ["SEPAY_SECRET_KEY", "spsk_live_" + "f".repeat(32)],
    ["SEPAY_SECRET_KEY", "spsk_test_short"],
    ["SEPAY_CHECKOUT_URL", "https://pay.sepay.vn/v1/checkout/init"],
    ["SEPAY_API_URL", "https://pgapi.sepay.vn"],
    ["SEPAY_RETURN_URL", ""],
    ["SEPAY_RETURN_URL", "javascript:alert(1)"],
    ["SEPAY_RETURN_URL", "http://localhost:3000/r#frag"],
    ["SEPAY_PAYMENT_METHOD", "CARD"],
    ["SEPAY_POLL_INTERVAL_SECONDS", "0"],
    ["SEPAY_POLL_INTERVAL_SECONDS", "61"],
    ["SEPAY_TIMEOUT_MS", "0"],
  ])("rejects invalid %s without exposing its value", (name, value) => {
    let message = "";
    try {
      paymentConfig({ ...sepayEnvironment(), [name]: value });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe(`Invalid ${name}`);
  });
  it("accepts NAPAS transfers and a tighter poll", () => {
    expect(
      paymentConfig({
        ...sepayEnvironment(),
        SEPAY_PAYMENT_METHOD: "NAPAS_BANK_TRANSFER",
        SEPAY_POLL_INTERVAL_SECONDS: "2",
      }).sepay,
    ).toMatchObject({
      paymentMethod: "NAPAS_BANK_TRANSFER",
      pollIntervalSeconds: 2,
    });
  });
});
