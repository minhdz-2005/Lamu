// Exact VND money in minor units (TC-PAY-33). Never touches floating point.
export const MAX_MINOR = 999999999999n; // NUMERIC(12,2) upper bound: 9999999999.99

export class MoneyError extends Error {
  readonly code = "INVALID_MONEY";
  constructor() {
    super("INVALID_MONEY");
    this.name = "MoneyError";
  }
}

// Wire format is `^\d+\.\d{2}$`; leading zeros are legal. The length cap keeps
// an oversized string from ever reaching BigInt.
const WIRE = /^([0-9]{1,32})\.([0-9]{2})$/;

export function parseMoney(text: string): bigint {
  const match = typeof text === "string" ? WIRE.exec(text) : null;
  if (!match) throw new MoneyError();
  const minor = BigInt(match[1] + match[2]);
  if (minor > MAX_MINOR) throw new MoneyError();
  return minor;
}

export function formatMinor(minor: bigint): string {
  if (minor < 0n || minor > MAX_MINOR) throw new MoneyError();
  return `${minor / 100n}.${(minor % 100n).toString().padStart(2, "0")}`;
}
