// PAY-18 structured logs: one JSON object per line on stdout/stderr, which
// Docker keeps per container. Base keys come first and cannot be replaced
// by a caller field. Callers pass static fields only: never error objects,
// payloads, URLs or configuration values.
export type LogLevel = "info" | "error";

const BASE_KEYS = new Set(["time", "level", "service", "event"]);

export function logLine(
  service: string,
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {},
): string {
  const extra = Object.fromEntries(
    Object.entries(fields).filter(([key]) => !BASE_KEYS.has(key)),
  );
  return JSON.stringify({
    time: new Date().toISOString(),
    level,
    service,
    event,
    ...extra,
  });
}
