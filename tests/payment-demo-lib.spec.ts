// PAY-21: the acceptance demo builds its messages and simulate signatures on
// the host. They must pass the same contract decoder and HMAC verifier the
// Payment service uses, or the demo would prove nothing.
import * as path from "node:path";
import { decodePaymentDelivery } from "../services/payment-service/src/messaging/contracts";
import { verifySimulateRequest } from "../services/payment-service/src/domain/simulate-signature";

type Publication = {
  exchange: string;
  routingKey: string;
  content: string;
  options: Record<string, unknown>;
};
type DemoLib = {
  reservationCreated(options?: Record<string, unknown>): {
    event_id: string;
    occurred_at: string;
    aggregate_id: string;
    payload: Record<string, string>;
  };
  eventCancelled(options: Record<string, unknown>): {
    event_id: string;
    payload: Record<string, string>;
  };
  publication(
    event: { event_id: string; event_type: string },
    correlationId: string,
  ): Publication;
  simulateHeaders(
    secret: string,
    paymentId: string,
    outcome: string,
    nowSeconds: number,
  ): Record<string, string>;
  secretsIn(text: string, secrets: Record<string, string>): string[];
  redact(text: string, secrets: Record<string, string>): string;
};
// The demo library is a CommonJS script run by plain node.
const lib = require(
  path.resolve(__dirname, "../scripts/payment-demo-lib.cjs"),
) as DemoLib;

const delivered = (publication: Publication) => ({
  content: Buffer.from(publication.content),
  fields: {
    exchange: publication.exchange,
    routingKey: publication.routingKey,
  } as never,
  properties: { ...publication.options, deliveryMode: 2 } as never,
});

describe("PAY-21 demo message and signature helpers", () => {
  const now = new Date("2026-12-11T10:00:00.250Z");

  it("builds a ReservationCreated the checkout queue accepts", () => {
    const event = lib.reservationCreated({
      now,
      amount: "150000.00",
      holdSeconds: 120,
    });
    const publication = lib.publication(event as never, "pay21-demo-checkout");
    expect(publication.exchange).toBe("luma.registration");
    expect(publication.routingKey).toBe("reservation.created.v1");
    const delivery = decodePaymentDelivery(
      "payment.checkout",
      delivered(publication),
    );
    expect(delivery.messageId).toBe(event.event_id);
    expect(delivery.correlationId).toBe("pay21-demo-checkout");
    expect(event.occurred_at).toBe("2026-12-11T10:00:00Z");
    expect(event.payload.total_amount).toBe("150000.00");
    expect(event.payload.expires_at).toBe("2026-12-11T10:02:00Z");
    expect(event.aggregate_id).toBe(event.payload.reservation_id);
  });

  it("uses fresh identifiers unless the caller fixes them", () => {
    const first = lib.reservationCreated({ now });
    const second = lib.reservationCreated({ now });
    expect(first.event_id).not.toBe(second.event_id);
    expect(first.payload.reservation_id).not.toBe(
      second.payload.reservation_id,
    );
    const fixed = lib.reservationCreated({
      now,
      eventId: "50000000-0000-4000-8000-000000000001",
      organizationId: "30000000-0000-4000-8000-000000000001",
    });
    expect(fixed.payload.event_id).toBe("50000000-0000-4000-8000-000000000001");
    expect(fixed.payload.organization_id).toBe(
      "30000000-0000-4000-8000-000000000001",
    );
  });

  it("builds an EventCancelled the cancellation queue accepts", () => {
    const event = lib.eventCancelled({
      now,
      eventId: "50000000-0000-4000-8000-000000000001",
      organizationId: "30000000-0000-4000-8000-000000000001",
      reason: "Demo cancellation",
    });
    const publication = lib.publication(event as never, "pay21-demo-cancel");
    expect(publication.exchange).toBe("luma.event");
    expect(publication.routingKey).toBe("event.cancelled.v1");
    const delivery = decodePaymentDelivery(
      "payment.event-cancelled",
      delivered(publication),
    );
    expect(delivery.messageId).toBe(event.event_id);
    expect(event.payload.cancelled_reason).toBe("Demo cancellation");
  });

  it("publishes persistent JSON with catalog metadata", () => {
    const event = lib.reservationCreated({ now });
    expect(lib.publication(event as never, "c-1").options).toEqual({
      persistent: true,
      contentType: "application/json",
      messageId: event.event_id,
      type: "ReservationCreated",
      timestamp: Math.floor(now.getTime() / 1000),
      correlationId: "c-1",
    });
  });

  it("signs simulate requests exactly as the service verifies them", () => {
    const secret = "s".repeat(32) + "-demo-only";
    const paymentId = "60000000-0000-4000-8000-000000000001";
    const nowSeconds = 1796978400;
    const headers = lib.simulateHeaders(
      secret,
      paymentId,
      "FAILURE",
      nowSeconds,
    );
    expect(Object.keys(headers).sort()).toEqual([
      "x-lamu-signature",
      "x-lamu-timestamp",
    ]);
    const proof = {
      timestamps: [headers["x-lamu-timestamp"]],
      signatures: [headers["x-lamu-signature"]],
      paymentId,
      outcome: "FAILURE",
      secret,
      nowSeconds,
    };
    expect(verifySimulateRequest(proof)).toBe(true);
    expect(verifySimulateRequest({ ...proof, outcome: "SUCCESS" })).toBe(false);
    expect(verifySimulateRequest({ ...proof, secret: secret + "x" })).toBe(
      false,
    );
  });

  it("names every secret that appears in a log text, and only those", () => {
    const secrets = { A_SECRET: "alpha-value-123", B_SECRET: "beta-value-456" };
    expect(lib.secretsIn("ok line\nbeta-value-456 leaked", secrets)).toEqual([
      "B_SECRET",
    ]);
    expect(lib.secretsIn("clean", secrets)).toEqual([]);
  });

  it("masks every secret value in an error hint", () => {
    const secrets = { A_SECRET: "alpha-value-123", B_SECRET: "beta-value-456" };
    expect(
      lib.redact("x alpha-value-123 y beta-value-456 alpha-value-123", secrets),
    ).toBe("x *** y *** ***");
  });
});
