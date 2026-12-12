import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

// PAY-18: Payment in the root Compose file, read back through Docker's own
// resolver (`docker compose config`), so the check sees what Compose runs.
// No image is built and no container starts. Synthetic values only; the
// user's .env is never read.
type Service = {
  profiles?: string[];
  ports?: unknown[];
  build?: { context: string; dockerfile: string; target?: string };
  command?: string[];
  environment?: Record<string, string>;
  depends_on?: Record<string, { condition: string }>;
  healthcheck?: { test: string[] };
  stop_grace_period?: string;
  restart?: string;
  networks?: Record<string, unknown>;
};

const HMAC = randomBytes(32).toString("hex");
function resolved(profile: string, extra: Record<string, string> = {}) {
  const result = spawnSync(
    "docker",
    [
      "compose",
      "--env-file",
      ".env.example",
      "--profile",
      profile,
      "config",
      "--format",
      "json",
    ],
    {
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      env: {
        ...process.env,
        ...require("../scripts/security-test-env.cjs")(),
        JWT_SECRET: randomBytes(48).toString("hex"),
        ...extra,
      },
    },
  );
  // Never print stderr: it can echo environment values.
  if (result.status !== 0) throw new Error("docker compose config failed");
  return JSON.parse(result.stdout).services as Record<string, Service>;
}

describe("PAY-18 Payment in docker-compose.yml", () => {
  let services: Record<string, Service>;
  beforeAll(() => {
    services = resolved("payment", { PAYMENT_SIMULATE_HMAC_SECRET: HMAC });
  }, 60000);

  const database =
    "postgresql://lumasoa:local_dev_only@payment-db:5432/payment_db";

  it("adds a migration job, the HTTP service and the worker under the payment profile", () => {
    for (const name of ["payment-migrate", "payment-service", "payment-worker"])
      expect(services[name]?.profiles).toEqual(["payment"]);
  });

  it("publishes no Payment port to the host (BR-PAY-08, TC-PAY-28)", () => {
    for (const name of [
      "payment-migrate",
      "payment-service",
      "payment-worker",
    ]) {
      expect(services[name].ports ?? []).toEqual([]);
      expect(Object.keys(services[name].networks ?? {})).toEqual(["backend"]);
    }
  });

  it("migrates payment_db once, from the tools stage, before anything starts", () => {
    const job = services["payment-migrate"];
    expect(job.build).toMatchObject({
      dockerfile: "services/payment-service/Dockerfile",
      target: "tools",
    });
    expect(job.command).toEqual([
      "npm",
      "run",
      "db:deploy",
      "-w",
      "@lamu/payment",
    ]);
    expect(job.environment).toEqual({ DATABASE_URL: database });
    expect(job.depends_on).toMatchObject({
      "payment-db": { condition: "service_healthy" },
    });
    expect(job.restart).toBe("no");
  });

  const runtimeEnvironment = {
    DATABASE_URL: database,
    RABBITMQ_URL: "amqp://luma:local_dev_only@rabbitmq:5672",
    IDENTITY_URL: "http://identity-service:8080",
    PAYMENT_SIMULATE_HMAC_SECRET: HMAC,
    PAYMENT_PROVIDER_MODE: "mock",
    PAYMENT_MOCK_DELAY_SECONDS: "5",
    RESERVATION_HOLD_TTL_SECONDS: "120",
    PAYMENT_PROBE_TIMEOUT_MS: "3000",
    PAYMENT_IDENTITY_TIMEOUT_MS: "3000",
    // PAY-23: SePay sandbox settings; the key stays empty unless .env sets it.
    SEPAY_MERCHANT_ID: "",
    SEPAY_SECRET_KEY: "",
    SEPAY_RETURN_URL: "http://localhost:3000/payments/return",
    SEPAY_PAYMENT_METHOD: "BANK_TRANSFER",
    SEPAY_POLL_INTERVAL_SECONDS: "5",
  };

  it("runs the HTTP service with readiness healthcheck and JSON request logs", () => {
    const service = services["payment-service"];
    expect(service.build).toMatchObject({
      dockerfile: "services/payment-service/Dockerfile",
    });
    expect(service.build?.target).toBeUndefined();
    expect(service.command ?? null).toBeNull();
    expect(service.environment).toEqual({
      ...runtimeEnvironment,
      HTTP_LOG: "1",
    });
    expect(service.healthcheck?.test.join(" ")).toContain(
      "http://localhost:8080/readyz",
    );
    expect(service.depends_on).toMatchObject({
      "payment-migrate": { condition: "service_completed_successfully" },
      rabbitmq: { condition: "service_healthy" },
    });
  });

  it("runs the worker from the same image with a bounded SIGTERM drain (TC-PAY-46)", () => {
    const worker = services["payment-worker"];
    expect(worker.build).toEqual(services["payment-service"].build);
    expect(worker.command).toEqual([
      "node",
      "services/payment-service/dist/messaging/worker.main.js",
    ]);
    expect(worker.environment).toEqual(runtimeEnvironment);
    expect(worker.stop_grace_period).toBe("40s");
    expect(worker.depends_on).toMatchObject({
      "payment-migrate": { condition: "service_completed_successfully" },
      rabbitmq: { condition: "service_healthy" },
    });
  });

  it("does not require the HMAC secret for stacks that do not run Payment", () => {
    const m1 = resolved("m1", { PAYMENT_SIMULATE_HMAC_SECRET: "" });
    expect(m1["payment-service"]).toBeUndefined();
    expect(m1.gateway).toBeDefined();
  }, 60000);

  it("keeps secrets out of the Compose file itself", () => {
    const text = readFileSync("docker-compose.yml", "utf8");
    expect(text).toContain(
      "PAYMENT_SIMULATE_HMAC_SECRET: ${PAYMENT_SIMULATE_HMAC_SECRET:-}",
    );
    expect(text).not.toMatch(/PAYMENT_SIMULATE_HMAC_SECRET: [0-9a-f]{32,}/);
  });
});

describe("PAY-18 services/payment-service/Dockerfile", () => {
  const text = () =>
    readFileSync("services/payment-service/Dockerfile", "utf8");
  const stage = (name: string) => {
    const all = text().split(/^FROM /m);
    const found = all.find((part) => new RegExp(`AS ${name}\\b`).test(part));
    if (!found) throw new Error(`stage ${name} missing`);
    return found;
  };

  it("pins the Node base image used by the other Node services", () => {
    const bases = [...text().matchAll(/^FROM (\S+)/gm)].map((m) => m[1]);
    expect(bases.filter((base) => base.startsWith("node:"))).toEqual([
      "node:24.19.0-bookworm-slim",
      "node:24.19.0-bookworm-slim",
    ]);
  });

  it("builds the runtime library and Payment, with Prisma generation", () => {
    expect(stage("build")).toContain(
      // The Payment build script runs prisma generate before tsc.
      "npm run build -w @lamu/runtime && npm run build -w @lamu/payment",
    );
  });

  it("offers a tools stage that only migrates", () => {
    expect(stage("tools")).toContain(
      'CMD ["npm","run","db:deploy","-w","@lamu/payment"]',
    );
    expect(stage("tools")).toContain("USER node");
  });

  it("runs as an unprivileged user with production deps and the event contracts", () => {
    const runtime = stage("runtime");
    expect(runtime).toContain("USER node");
    expect(runtime).toContain(
      "COPY shared/contracts/events shared/contracts/events",
    );
    expect(runtime).toContain("--from=production-deps /app/node_modules");
    expect(runtime).toContain(
      'CMD ["node","services/payment-service/dist/main.js"]',
    );
    expect(runtime).not.toMatch(/COPY[^\n]*\.env/);
  });
});
