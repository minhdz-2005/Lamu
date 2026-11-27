import { randomUUID } from "node:crypto";
import { HttpException } from "@nestjs/common";
import type { Request } from "express";

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface RawHeaderCarrier {
  rawHeaders?: string[];
  headers?: Record<string, string | string[] | undefined>;
}

/** Reads all header values case-insensitively without collapsing duplicates. */
export function readHeaderValues(
  req: RawHeaderCarrier | Request,
  name: string,
): string[] {
  const target = name.toLowerCase();
  if (Array.isArray(req.rawHeaders)) {
    const values: string[] = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (req.rawHeaders[i].toLowerCase() === target) {
        values.push(req.rawHeaders[i + 1]);
      }
    }
    return values;
  }
  const raw = req.headers?.[target];
  if (raw === undefined) return [];
  return Array.isArray(raw) ? raw : [raw];
}

export function resolveRequestId(req: RawHeaderCarrier | Request): string {
  const ids = readHeaderValues(req, "x-request-id");
  return ids.length === 1 && UUID_REGEX.test(ids[0]) ? ids[0] : randomUUID();
}

export interface VerifiedIdentity {
  userId: string;
  email: string | null;
}

/**
 * Extracts verified identity forwarded via X-User-Id / X-User-Email.
 * Rejects duplicate or malformed headers to prevent header-smuggling.
 */
export function extractVerifiedIdentity(
  req: RawHeaderCarrier | Request,
  options: { requireEmail?: boolean } = {},
): VerifiedIdentity {
  const users = readHeaderValues(req, "x-user-id");
  const emails = readHeaderValues(req, "x-user-email");

  if (users.length !== 1 || !UUID_REGEX.test(users[0]) || emails.length > 1) {
    throw new HttpException(
      {
        code: "UNAUTHENTICATED",
        message: "Missing or invalid verified identity",
      },
      401,
    );
  }

  const email = emails[0]?.trim().toLowerCase() ?? null;
  if (options.requireEmail && (!email || !email.includes("@"))) {
    throw new HttpException(
      { code: "VALIDATION_FAILED", message: "Missing verified X-User-Email" },
      400,
    );
  }

  return { userId: users[0], email };
}
