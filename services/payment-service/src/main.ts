import { paymentConfig } from "./config";
import { createPaymentApp } from "./app";
import { logLine } from "./logging";

async function main() {
  const config = paymentConfig(process.env);
  const app = await createPaymentApp(config);
  await app.listen(config.port, "0.0.0.0");
}
main().catch(() => {
  process.stderr.write(
    logLine("payment-service", "error", "startup_failed", {
      message: "Payment startup failed; check configuration and dependencies",
    }) + "\n",
  );
  process.exitCode = 1;
});
