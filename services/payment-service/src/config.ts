export interface PaymentConfig {
  readonly port: number;
  readonly databaseUrl: string;
  readonly rabbitUrl: string;
  readonly identityUrl: string;
  readonly simulateHmacSecret: string;
  readonly providerMode: "mock" | "manual";
  readonly mockDelaySeconds: number;
  readonly holdTtlSeconds: number;
  readonly probeTimeoutMs: number;
  // PAY-16: Identity authorization check; a timeout answers 502.
  readonly identityTimeoutMs: number;
  readonly rateLimit: number;
  readonly authRateLimit: number;
}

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
  const simulateHmacSecret = env.PAYMENT_SIMULATE_HMAC_SECRET ?? "";
  if (
    Buffer.byteLength(simulateHmacSecret) < 32 ||
    /local_dev_only|change_me|placeholder/i.test(simulateHmacSecret)
  )
    invalid("PAYMENT_SIMULATE_HMAC_SECRET");
  const providerMode = env.PAYMENT_PROVIDER_MODE ?? "mock";
  if (providerMode !== "mock" && providerMode !== "manual")
    return invalid("PAYMENT_PROVIDER_MODE");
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
    mockDelaySeconds,
    holdTtlSeconds,
    probeTimeoutMs: integer("PAYMENT_PROBE_TIMEOUT_MS", 3000, 60000),
    identityTimeoutMs: integer("PAYMENT_IDENTITY_TIMEOUT_MS", 3000, 60000),
    rateLimit: integer("RATE_LIMIT_MAX", 100, 100000),
    authRateLimit: integer("AUTH_RATE_LIMIT_MAX", 20, 100000),
  });
}
