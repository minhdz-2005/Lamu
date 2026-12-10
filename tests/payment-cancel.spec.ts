import {
  decideCancellation,
  EVENT_CANCELLED_REASON,
} from "../services/payment-service/src/domain/cancellation";
import {
  CancellationError,
  createCancellationHandler,
  type CancellationRepository,
} from "../services/payment-service/src/application/cancel-event-payments";
import {
  decodePaymentDelivery,
  type PaymentDelivery,
} from "../services/payment-service/src/messaging/contracts";
import { deliveryFixture } from "./payment-event-fixtures";

function cancelled(): PaymentDelivery {
  return decodePaymentDelivery(
    "payment.event-cancelled",
    deliveryFixture("EventCancelled"),
  );
}

describe("PAY-15 cancellation decision", () => {
  it("uses the short stable reason (DEC-19)", () => {
    expect(EVENT_CANCELLED_REASON).toBe("EVENT_CANCELLED");
  });

  it.each([
    ["PENDING", "FAIL"],
    ["SUCCEEDED", "REFUND_REMAINING"],
    ["FAILED", "NONE"],
    ["REFUNDED", "NONE"],
    ["pending", "NONE"],
    ["", "NONE"],
  ])("maps a %s payment to %s (TC-PAY-10/11)", (status, action) => {
    expect(decideCancellation(status)).toBe(action);
  });
});

describe("PAY-15 EventCancelled application boundary", () => {
  it("passes a normalized cancellation to the transaction port", async () => {
    const delivery = cancelled();
    const before = structuredClone(delivery);
    const cancelEvent = jest.fn(async () => ({ kind: "DUPLICATE" as const }));
    await createCancellationHandler({ cancelEvent })(delivery);
    expect(cancelEvent).toHaveBeenCalledTimes(1);
    expect(cancelEvent).toHaveBeenCalledWith({
      messageId: "10000000-0000-4000-8000-0000000000e1",
      eventId: "50000000-0000-4000-8000-000000000001",
      organizationId: "30000000-0000-4000-8000-000000000001",
      cancelledReason: "Speaker unavailable",
      cancelledAt: "2026-11-23T00:00:00Z",
    });
    expect(delivery).toEqual(before);
  });

  it("lower-cases identifiers so every writer uses the same event lock key", async () => {
    const delivery = cancelled();
    const event = delivery.event as Extract<
      PaymentDelivery["event"],
      { event_type: "EventCancelled" }
    >;
    const upper = {
      ...delivery,
      messageId: delivery.messageId.toUpperCase(),
      event: {
        ...event,
        event_id: event.event_id.toUpperCase(),
        aggregate_id: event.aggregate_id.toUpperCase(),
        payload: {
          ...event.payload,
          event_id: event.payload.event_id.toUpperCase(),
          organization_id: event.payload.organization_id.toUpperCase(),
        },
      },
    } as PaymentDelivery;
    const cancelEvent = jest.fn(async () => ({ kind: "DUPLICATE" as const }));
    await createCancellationHandler({ cancelEvent })(upper);
    expect(cancelEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: "10000000-0000-4000-8000-0000000000e1",
        eventId: "50000000-0000-4000-8000-000000000001",
        organizationId: "30000000-0000-4000-8000-000000000001",
      }),
    );
  });

  it("rejects a ReservationCreated delivery without touching the database", async () => {
    const delivery = decodePaymentDelivery(
      "payment.checkout",
      deliveryFixture(),
    );
    const cancelEvent = jest.fn();
    await expect(
      createCancellationHandler({ cancelEvent })(delivery),
    ).rejects.toEqual(new CancellationError("INVALID_CANCELLATION"));
    expect(cancelEvent).not.toHaveBeenCalled();
  });

  it("rejects a delivery whose message ID is not its envelope ID", async () => {
    const delivery = {
      ...cancelled(),
      messageId: "10000000-0000-4000-8000-0000000000e2",
    };
    const cancelEvent = jest.fn();
    await expect(
      createCancellationHandler({ cancelEvent })(delivery),
    ).rejects.toMatchObject({ code: "INVALID_CANCELLATION" });
    expect(cancelEvent).not.toHaveBeenCalled();
  });

  it("rejects an envelope that no longer matches the contract", async () => {
    const delivery = cancelled();
    const broken = {
      ...delivery,
      event: {
        ...delivery.event,
        payload: { ...delivery.event.payload, cancelled_reason: "" },
      },
    } as PaymentDelivery;
    const cancelEvent = jest.fn();
    await expect(
      createCancellationHandler({ cancelEvent })(broken),
    ).rejects.toMatchObject({ code: "INVALID_CANCELLATION" });
    expect(cancelEvent).not.toHaveBeenCalled();
  });

  it("propagates a repository failure so the consumer retries and dead-letters it", async () => {
    const failure = new CancellationError("CANCELLATION_MISMATCH");
    const repository: CancellationRepository = {
      cancelEvent: jest.fn(async () => {
        throw failure;
      }),
    };
    await expect(
      createCancellationHandler(repository)(cancelled()),
    ).rejects.toBe(failure);
  });
});
