import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  allowsIdentityRequest,
  identityPath,
  identityQueryKeys,
} from "../src/lib/authMode";
import { FALLBACK } from "../src/lib/errors";

const FRONTEND = resolve(__dirname, "..");
const REPO = resolve(FRONTEND, "..");
const UUID = "0f8e2a6c-4b3d-4e1f-9a7b-2c5d8e1f4a3b";
const SLUG = "hoi-thao-2026";

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(entry)) out.push(path);
  }
  return out;
}

/** Index of the `}` matching the `{` that follows the `$` at `dollar`. */
function closeBrace(text: string, dollar: number): number {
  let depth = 0;
  for (let i = dollar + 1; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return i;
  }
  return text.length;
}

/**
 * Static shape of a template path: a hole that fills a whole segment is an id,
 * a hole glued to literal text (query, suffix) carries no path structure.
 */
function resolvePath(raw: string): string {
  let text = "";
  for (let i = 0; i < raw.length; ) {
    if (raw[i] !== "$" || raw[i + 1] !== "{") {
      text += raw[i++];
      continue;
    }
    if (text.endsWith("/")) text += UUID;
    i = closeBrace(raw, i) + 1;
  }
  const pathname = text.split("?")[0].replace(/\/$/, "");
  // The composition is keyed by slug (BR-FMT-04), never by a UUID.
  return pathname === `/public/events/${UUID}/details`
    ? `/public/events/${SLUG}/details`
    : pathname;
}

/** Content of the string literal starting at `start`, or null. */
function literal(text: string, start: number): string | null {
  const quote = text[start];
  if (!"`\"'".includes(quote)) return null;
  let out = "";
  let braces = 0;
  for (let i = start + 1; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (quote === "`" && c === "$" && text[i + 1] === "{") {
      braces++;
      out += "${";
      i++;
    } else if (braces > 0) {
      if (c === "{") braces++;
      else if (c === "}") braces--;
      out += c;
    } else if (c === quote) return out;
    else out += c;
  }
  return null;
}

/** Index of the `)` closing the call whose `(` sits at `open`. */
function matchingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length && i - open < 4000; i++) {
    const c = text[i];
    if ("`\"'".includes(c)) {
      const value = literal(text, i);
      if (value !== null) i += value.length + 1;
      continue;
    }
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c) && --depth === 0) return i;
  }
  return -1;
}

interface CallSite {
  file: string;
  method: string;
  path: string;
  query: string;
}

const CALL =
  /\b(?:request|rawRequest|call|mutation)\s*(?:<[\s\S]{0,300}?>)?\s*\(/g;
const QUOTED_ARG = /[`"]([^`"]*)[`"]\s*,/g;

/** First argument of every client-side call into the request layer. */
function apiCallSites(): CallSite[] {
  const sites: CallSite[] = [];
  for (const file of sourceFiles(join(FRONTEND, "src"))) {
    if (/[\\/]src[\\/](mock|app[\\/]api)[\\/]/.test(file)) continue;
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(CALL)) {
      const open = match.index + match[0].lastIndexOf("(");
      const close = matchingParen(text, open);
      if (close < 0) continue;
      const args = text
        .slice(open + 1, close)
        .replace(/^(?:\s|\/\/[^\n]*\n)+/, "");
      if (!/^[`"']/.test(args)) continue;
      const first = literal(args, 0);
      if (first === null) continue;
      const isMutation = /^mutation\b/.test(match[0]);
      const raw = isMutation
        ? [...args.matchAll(QUOTED_ARG)][1]?.[1] ?? ""
        : first;
      if (!raw.startsWith("/")) continue;
      sites.push({
        file: file.slice(FRONTEND.length + 1).replace(/\\/g, "/"),
        method: isMutation
          ? first
          : args.match(/\bmethod:\s*[`"']([A-Z]+)[`"']/)?.[1] ?? "GET",
        path: resolvePath(raw),
        query: raw.includes("?") ? raw.slice(raw.indexOf("?") + 1) : "",
      });
    }
  }
  return sites;
}

test("every client call site is admitted by the identity allowlist", () => {
  const sites = apiCallSites();
  // A scanner that stops matching would guard nothing, so pin what it must see.
  assert.ok(sites.length >= 30, `only found ${sites.length} call sites`);
  const covered = new Set(sites.map((site) => site.file));
  for (const owner of [
    "src/features/organizer",
    "src/features/event-detail",
    "src/features/event-discovery",
    "src/features/auth",
    "src/lib",
  ])
    assert.ok(
      [...covered].some((file) => file.startsWith(owner)),
      `no call site found under ${owner}`,
    );
  for (const site of sites) {
    const label = `${site.method} ${site.path} (${site.file})`;
    assert.ok(identityPath(site.path), `path not recognized: ${label}`);
    assert.ok(allowsIdentityRequest(site.method, site.path), `blocked: ${label}`);
  }
});

test("call sites only send query keys the proxy forwards", () => {
  for (const site of apiCallSites()) {
    const sent = site.query
      .split("&")
      .filter((pair) => pair && !pair.includes("${"))
      .map((pair) => pair.split("=")[0]);
    const allowed = identityQueryKeys(site.path);
    for (const key of sent)
      assert.ok(
        allowed.includes(key),
        `${site.path} sends ?${key}= but the proxy forwards ${allowed.join(",") || "nothing"}`,
      );
  }
});

/** Codes the contract documents; the UI shows its generic sentence for these. */
const SHARED_GENERIC = ["INTERNAL_ERROR", "SERVICE_UNAVAILABLE"];

function documentedErrorCodes(): string[] {
  const catalog = readFileSync(join(REPO, "docs/api/catalog.md"), "utf8");
  const sharedRow = catalog
    .split("\n")
    .find((line) => line.startsWith("| Mã lỗi dùng chung |"));
  assert.ok(sharedRow, "catalog §0 error-code row is gone");
  const conventions = readFileSync(
    join(REPO, "docs/ui/00-conventions.md"),
    "utf8",
  );
  const section = conventions.split("## 3.")[1]?.split("## 4.")[0];
  assert.ok(section, "00-conventions §3 is gone");
  return [
    ...new Set([
      ...[...sharedRow.matchAll(/`([A-Z][A-Z0-9_]{3,})`/g)].map((m) => m[1]),
      ...[...section.matchAll(/^\| `([A-Z][A-Z0-9_]{3,})`/gm)].map((m) => m[1]),
    ]),
  ];
}

test("error copy covers every code the contract documents", () => {
  const codes = documentedErrorCodes();
  assert.ok(codes.length >= 20, `only found ${codes.length} codes`);
  for (const code of codes)
    assert.ok(
      SHARED_GENERIC.includes(code) || FALLBACK[code] !== undefined,
      `${code} has no Vietnamese copy`,
    );
  // Copy for a code no contract row defines is drift in the other direction.
  // These three are thrown by the client itself, never returned by a service.
  const clientOnly = [
    "SESSION_LOGGING_OUT",
    "INVALID_RECOVERY",
    "OPERATION_RETRY_EXPIRED",
  ];
  for (const code of Object.keys(FALLBACK))
    assert.ok(
      codes.includes(code) || clientOnly.includes(code),
      `${code} is mapped but not documented`,
    );
});

/**
 * payment-service is not implemented, so a hold in real mode can only expire.
 * The hint must therefore stay mode-specific: dropping the `authMode` gate puts
 * "we are processing a mock transaction" in front of a user on the real Gateway.
 */
test("real mode does not tell the buyer a mock transaction is running", () => {
  const file = "src/features/event-detail/BookingPanel.tsx";
  const text = readFileSync(join(FRONTEND, file), "utf8");
  const mockAt = text.indexOf("giao dịch mock");
  const realAt = text.indexOf("chưa có cổng thanh toán");
  assert.ok(mockAt > 0 && realAt > 0, `hold hint copy in ${file} was renamed`);
  const gate = text.lastIndexOf('authMode === "mock"', mockAt);
  assert.ok(gate > 0 && mockAt - gate < 120, "mock hint lost its authMode gate");
  assert.ok(mockAt < realAt, "expected the real hint after the mock branch");
  assert.ok(
    !text.slice(realAt, realAt + 200).includes("mock"),
    "the real-mode hint names the mock provider",
  );
});
