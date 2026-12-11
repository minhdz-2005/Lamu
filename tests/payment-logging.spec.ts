import { logLine } from "../services/payment-service/src/logging";

// PAY-18 structured logs: one JSON object per line, fixed base keys first,
// caller fields after; a caller field can never replace a base key.
describe("PAY-18 structured log lines", () => {
  it("renders one JSON line with time, level, service and event", () => {
    const line = logLine("payment-worker", "info", "worker_ready", {
      message: "Payment checkout worker ready",
    });
    expect(line).not.toContain("\n");
    const parsed = JSON.parse(line);
    expect(Object.keys(parsed)).toEqual([
      "time",
      "level",
      "service",
      "event",
      "message",
    ]);
    expect(parsed).toEqual({
      time: expect.stringMatching(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      ),
      level: "info",
      service: "payment-worker",
      event: "worker_ready",
      message: "Payment checkout worker ready",
    });
  });

  it("keeps base keys when a field tries to override them", () => {
    const parsed = JSON.parse(
      logLine("payment-worker", "error", "consumer_failure", {
        level: "info",
        service: "spoofed",
        event: "x",
        time: "never",
        queue: "payment.checkout",
      }),
    );
    expect(parsed).toMatchObject({
      level: "error",
      service: "payment-worker",
      event: "consumer_failure",
      queue: "payment.checkout",
    });
    expect(parsed.time).not.toBe("never");
  });

  it("escapes line breaks inside values, so one call stays one line", () => {
    const line = logLine("payment-service", "error", "startup_failed", {
      message: "a\nb\r\nc",
    });
    expect(line.split("\n")).toHaveLength(1);
    expect(JSON.parse(line).message).toBe("a\nb\r\nc");
  });
});
