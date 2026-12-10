// PAY-12 read model. Values are already in wire form: lowercase UUIDs, decimal
// strings with two places and RFC3339 UTC timestamps with milliseconds.
export type PaymentRecord = Readonly<{
  id: string;
  reservationId: string;
  eventId: string;
  organizationId: string;
  status: string;
  amount: string;
  currency: string;
  providerReference: string | null;
  expiresAt: string;
  settlementDueAt: string | null;
  refundedAmount: string;
  createdAt: string;
  updatedAt: string;
}>;

export interface PaymentLookupRepository {
  findById(paymentId: string): Promise<PaymentRecord | null>;
  findByReservation(reservationId: string): Promise<PaymentRecord | null>;
}
