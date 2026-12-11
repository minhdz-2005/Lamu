import { connect } from "amqplib";
import { parseReplayArgs, replayDeadLetters } from "./dlq-replay";

const CONFIRM_TIMEOUT_MS = 10_000;

// Ops CLI (PAY-17): npm run dlq:replay -w @lamu/payment -- --queue <q> [--count N]
// Needs only RABBITMQ_URL; prints a JSON report and never the URL.
async function main(): Promise<void> {
  const args = parseReplayArgs(process.argv.slice(2));
  const url = process.env.RABBITMQ_URL;
  if (!url) throw new Error("RABBITMQ_URL is required");
  const connection = await connect(url);
  try {
    const channel = await connection.createConfirmChannel();
    const report = await replayDeadLetters(channel, args.queue, args.count, {
      confirmTimeoutMs: CONFIRM_TIMEOUT_MS,
    });
    process.stdout.write(JSON.stringify(report) + "\n");
    if (report.stopped !== "DONE" && report.stopped !== "EMPTY")
      process.exitCode = 1;
    // Closing returns any message left unacked to its DLQ.
    await channel.close();
  } finally {
    await connection.close();
  }
}

main().catch((error: unknown) => {
  const code = error instanceof Error && "code" in error ? error.code : null;
  process.stderr.write(
    JSON.stringify({ error: typeof code === "string" ? code : "FAILED" }) +
      "\n",
  );
  process.exitCode = 1;
});
