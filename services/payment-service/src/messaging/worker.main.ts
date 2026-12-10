import { paymentConfig } from "../config";
import { startPaymentCheckoutWorker } from "./checkout-worker";
import { runCheckoutWorkerProcess } from "./worker-process";

void runCheckoutWorkerProcess({
  start: async () => startPaymentCheckoutWorker(paymentConfig(process.env)),
  signals: process,
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  fail: () => {
    process.exitCode = 1;
  },
});
