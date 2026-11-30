import { paymentConfig } from "./config";
import { createPaymentApp } from "./app";

async function main() {
  const config = paymentConfig(process.env);
  const app = await createPaymentApp(config);
  await app.listen(config.port, "0.0.0.0");
}
main().catch(() => {
  process.stderr.write(
    "Payment startup failed; check configuration and dependencies\n",
  );
  process.exitCode = 1;
});
