export interface PaymentConfig {
  readonly port: number;
  readonly databaseUrl: string;
  readonly rabbitUrl: string;
  readonly identityUrl: string;
  readonly simulateHmacSecret: string;
  readonly providerMode: "mock" | "manual" | "sepay_sandbox";
  // PAY-23 / ADR-0012 DEC-34: only in sepay_sandbox mode, otherwise null.
  readonly sepay: Readonly<SepayConfig> | null;
  readonly mockDelaySeconds: number;
  readonly holdTtlSeconds: number;
  readonly probeTimeoutMs: number;
  // PAY-16: Identity authorization check; a timeout answers 502.
  readonly identityTimeoutMs: number;
  readonly rateLimit: number;
  readonly authRateLimit: number;
}

export interface SepayConfig {
  readonly merchantId: string;
  readonly secretKey: string;
  readonly checkoutUrl: string;
  readonly apiUrl: string;
  readonly returnUrl: string;
  readonly paymentMethod: "BANK_TRANSFER" | "NAPAS_BANK_TRANSFER";
  readonly pollIntervalSeconds: number;
  readonly timeoutMs: number;
}

const SEPAY_SANDBOX_CHECKOUT = "https://pay-sandbox.sepay.vn/v1/checkout/init";
const SEPAY_SANDBOX_API = "https://pgapi-sandbox.sepay.vn";

export function paymentConfig(env: NodeJS.ProcessEnv): Readonly<PaymentConfig> {
  const invalid = (name: string): never => {
    throw new Error("Invalid " + name);
  };
  const integer = (name: string, fallback: number, max: number) => {
    const raw = env[name] ?? String(fallback);
    if (!/^\d+$/.test(raw)) return invalid(name);
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 1 || value > max)
      return invalid(name);
    return value;
  };
  const url = (
    name: string,
    protocols: readonly string[],
    database = false,
  ) => {
    const raw = env[name];
    if (!raw) return invalid(name);
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return invalid(name);
    }
    if (
      !protocols.includes(parsed.protocol) ||
      !parsed.hostname ||
      parsed.hash ||
      (database && parsed.pathname.length < 2)
    )
      return invalid(name);
    if (
      name === "IDENTITY_URL" &&
      (parsed.username || parsed.password || parsed.search)
    )
      return invalid(name);
    return raw;
  };
  // Sandbox only: a production host or a live key can never be configured.
  const sepayConfig = (): Readonly<SepayConfig> => {
    const merchantId = env.SEPAY_MERCHANT_ID ?? "";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(merchantId))
      return invalid("SEPAY_MERCHANT_ID");
    const secretKey = env.SEPAY_SECRET_KEY ?? "";
    if (!/^spsk_test_[\x21-\x7e]{16,256}$/.test(secretKey))
      return invalid("SEPAY_SECRET_KEY");
    const checkoutUrl = env.SEPAY_CHECKOUT_URL ?? SEPAY_SANDBOX_CHECKOUT;
    if (checkoutUrl !== SEPAY_SANDBOX_CHECKOUT)
      return invalid("SEPAY_CHECKOUT_URL");
    const apiUrl = env.SEPAY_API_URL ?? SEPAY_SANDBOX_API;
    if (apiUrl !== SEPAY_SANDBOX_API) return invalid("SEPAY_API_URL");
    const returnUrl = url("SEPAY_RETURN_URL", ["http:", "https:"]);
    const paymentMethod = env.SEPAY_PAYMENT_METHOD ?? "BANK_TRANSFER";
    if (
      paymentMethod !== "BANK_TRANSFER" &&
      paymentMethod !== "NAPAS_BANK_TRANSFER"
    )
      return invalid("SEPAY_PAYMENT_METHOD");
    return Object.freeze({
      merchantId,
      secretKey,
      checkoutUrl,
      apiUrl,
      returnUrl,
      paymentMethod,
      pollIntervalSeconds: integer("SEPAY_POLL_INTERVAL_SECONDS", 5, 60),
      timeoutMs: integer("SEPAY_TIMEOUT_MS", 5000, 60000),
    });
  };
  const simulateHmacSecret = env.PAYMENT_SIMULATE_HMAC_SECRET ?? "";
  if (
    Buffer.byteLength(simulateHmacSecret) < 32 ||
    /local_dev_only|change_me|placeholder/i.test(simulateHmacSecret)
  )
    invalid("PAYMENT_SIMULATE_HMAC_SECRET");
  const providerMode = env.PAYMENT_PROVIDER_MODE ?? "mock";
  if (
    providerMode !== "mock" &&
    providerMode !== "manual" &&
    providerMode !== "sepay_sandbox"
  )
    return invalid("PAYMENT_PROVIDER_MODE");
  const sepay = providerMode === "sepay_sandbox" ? sepayConfig() : null;
  const mockDelaySeconds = integer("PAYMENT_MOCK_DELAY_SECONDS", 5, 86400);
  const holdTtlSeconds = integer("RESERVATION_HOLD_TTL_SECONDS", 120, 86400);
  if (mockDelaySeconds >= holdTtlSeconds) invalid("PAYMENT_MOCK_DELAY_SECONDS");
  return Object.freeze({
    port: integer("PORT", 8080, 65535),
    databaseUrl: url("DATABASE_URL", ["postgres:", "postgresql:"], true),
    rabbitUrl: url("RABBITMQ_URL", ["amqp:", "amqps:"]),
    identityUrl: url("IDENTITY_URL", ["http:", "https:"]),
    simulateHmacSecret,
    providerMode,
    sepay,
    mockDelaySeconds,
    holdTtlSeconds,
    probeTimeoutMs: integer("PAYMENT_PROBE_TIMEOUT_MS", 3000, 60000),
    identityTimeoutMs: integer("PAYMENT_IDENTITY_TIMEOUT_MS", 3000, 60000),
    rateLimit: integer("RATE_LIMIT_MAX", 100, 100000),
    authRateLimit: integer("AUTH_RATE_LIMIT_MAX", 20, 100000),
  });
}
