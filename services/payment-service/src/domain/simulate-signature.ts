import { createHmac, timingSafeEqual } from "node:crypto";

// DEC-05 check for POST /internal/payments/{paymentId}/simulate. Pure apart
// from node:crypto: the caller passes every header value it received (so a
// duplicated header is rejected) and the current epoch seconds.
export interface SimulateRequestProof {
  readonly timestamps: readonly string[];
  readonly signatures: readonly string[];
  readonly paymentId: string;
  readonly outcome: string;
  readonly secret: string;
  readonly nowSeconds: number;
}

export const SIMULATE_WINDOW_SECONDS = 300;
const TIMESTAMP = /^\d{1,12}$/;
const SIGNATURE = /^sha256=([0-9a-f]{64})$/;

// Header shape and replay window only: lets the endpoint answer 401 before it
// validates the body or reveals anything about the payment.
export function hasSimulateProof(
  proof: Pick<
    SimulateRequestProof,
    "timestamps" | "signatures" | "secret" | "nowSeconds"
  >,
): boolean {
  if (proof.timestamps.length !== 1 || proof.signatures.length !== 1)
    return false;
  const [timestamp] = proof.timestamps;
  return (
    TIMESTAMP.test(timestamp) &&
    SIGNATURE.test(proof.signatures[0]) &&
    Buffer.byteLength(proof.secret) >= 32 &&
    Math.abs(proof.nowSeconds - Number(timestamp)) <= SIMULATE_WINDOW_SECONDS
  );
}

export function verifySimulateRequest(proof: SimulateRequestProof): boolean {
  if (!hasSimulateProof(proof)) return false;
  const [timestamp] = proof.timestamps;
  const match = SIGNATURE.exec(proof.signatures[0])!;
  const expected = createHmac("sha256", proof.secret)
    .update(`${timestamp}.${proof.paymentId}.${proof.outcome}`)
    .digest();
  // Both buffers are 32 bytes here: the format was checked above.
  return timingSafeEqual(expected, Buffer.from(match[1], "hex"));
}
