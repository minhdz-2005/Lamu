import { createPaymentHandler } from "../services/payment-service/src/application/create-payment";
import { decodePaymentDelivery } from "../services/payment-service/src/messaging/contracts";
import { deliveryFixture } from "./payment-event-fixtures";

const config = { providerMode: "mock" as const, mockDelaySeconds: 5 };
function delivery() {
  const value = decodePaymentDelivery("payment.checkout", deliveryFixture());
  if (value.event.event_type !== "ReservationCreated")
    throw new Error("Unexpected fixture");
  return { ...value, event: value.event };
}

describe("PAY-05 ReservationCreated application boundary", () => {
  it("accepts SePay sandbox without starting the mock schedule", async () => {
    const createReservation = jest.fn(async () => {});
    const policy = {
      providerMode: "sepay_sandbox" as const,
      mockDelaySeconds: 5,
    };
    await createPaymentHandler({ createReservation }, policy)(delivery());
    expect(createReservation).toHaveBeenCalledWith(expect.any(Object), policy);
  });
  it("passes an immutable normalized reservation and scheduling policy to the transaction port", async () => {
    const input = delivery();
    const before = structuredClone(input);
    const createReservation = jest.fn(async () => {});
    await createPaymentHandler({ createReservation }, config)(input);
    expect(createReservation).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: input.messageId,
        reservationId: input.event.payload.reservation_id,
        eventId: input.event.payload.event_id,
        organizationId: input.event.payload.organization_id,
        userId: input.event.payload.user_id,
        amount: "300000.00",
        currency: "VND",
        expiresAt: input.event.payload.expires_at,
        correlationId: input.correlationId,
      }),
      config,
    );
    expect(input).toEqual(before);
  });

  it.each(["0.00", "000.00", "9999999999.99", "0001.00"])(
    "keeps exact wire money %s without Number arithmetic",
    async (amount) => {
      const input = delivery();
      const createReservation = jest.fn(async () => {});
      await createPaymentHandler(
        { createReservation },
        config,
      )({
        ...input,
        event: {
          ...input.event,
          payload: { ...input.event.payload, total_amount: amount },
        },
      });
      expect(createReservation).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    "-1.00",
    "1e2",
    "1.001",
    "10000000000.00",
    "NaN",
    "1",
    "1".repeat(4096) + ".00",
  ])(
    "rejects invalid money %s before opening a transaction",
    async (amount) => {
      const input = delivery();
      const createReservation = jest.fn(async () => {});
      await expect(
        createPaymentHandler(
          { createReservation },
          config,
        )({
          ...input,
          event: {
            ...input.event,
            payload: { ...input.event.payload, total_amount: amount },
          },
        }),
      ).rejects.toThrow("INVALID_RESERVATION");
      expect(createReservation).not.toHaveBeenCalled();
    },
  );

  it("rejects another event type, mismatched identity and unsupported currency", async () => {
    const createReservation = jest.fn(async () => {});
    const input = delivery();
    const invalid = [
      decodePaymentDelivery(
        "payment.event-cancelled",
        deliveryFixture("EventCancelled"),
      ),
      { ...input, messageId: "10000000-0000-4000-8000-000000000001" },
      {
        ...input,
        event: {
          ...input.event,
          payload: { ...input.event.payload, currency: "USD" },
        },
      },
    ];
    for (const value of invalid)
      await expect(
        createPaymentHandler({ createReservation }, config)(value),
      ).rejects.toThrow("INVALID_RESERVATION");
    expect(createReservation).not.toHaveBeenCalled();
  });

  it("propagates transaction failure so the consumer cannot ACK it", async () => {
    const createReservation = jest.fn(async () => {
      throw new Error("transaction failed");
    });
    await expect(
      createPaymentHandler({ createReservation }, config)(delivery()),
    ).rejects.toThrow("transaction failed");
  });

  it.each([0, -1, NaN, Infinity, 1.5, 86401])(
    "rejects invalid scheduling delay %s",
    (mockDelaySeconds) => {
      expect(() =>
        createPaymentHandler(
          { createReservation: async () => {} },
          { ...config, mockDelaySeconds },
        ),
      ).toThrow("INVALID_SCHEDULING");
    },
  );
});
