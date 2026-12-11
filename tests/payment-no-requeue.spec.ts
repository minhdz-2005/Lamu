import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// PAY-17 (BR-ASY-03): a regression guard over Payment's own source. Retries
// stay in process; a NACK never requeues and nothing rejects with requeue.
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "generated") return [];
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

describe("PAY-17 no requeue in Payment source", () => {
  const files = sources("services/payment-service/src").map((path) => ({
    path,
    text: readFileSync(path, "utf8"),
  }));

  it("NACKs only with requeue=false, and only in the consumer", () => {
    const calls = files.flatMap(({ path, text }) =>
      [...text.matchAll(/\.nack\(([^)]*)\)/g)].map((match) => ({
        path: path.replace(/\\/g, "/"),
        args: match[1].replace(/\s+/g, ""),
      })),
    );
    expect(calls).toEqual([
      {
        path: "services/payment-service/src/messaging/consumer.ts",
        args: "message,false,false",
      },
    ]);
  });

  it("never asks the broker to requeue", () => {
    for (const { path, text } of files) {
      expect({
        path,
        hits: text.match(/requeue\s*:\s*true|\.reject\(/g),
      }).toEqual({ path, hits: null });
    }
  });
});
