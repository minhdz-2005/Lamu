-- A provider capture is money received even when the reservation has already
-- failed. Keep the receipt separate from immutable reservation payment status.
ALTER TABLE payments ADD COLUMN provider_closed_at TIMESTAMPTZ(6);
CREATE TABLE provider_captures (
  transaction_id VARCHAR(128) PRIMARY KEY,
  payment_id UUID NOT NULL UNIQUE,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  currency CHAR(3) NOT NULL CHECK (currency = 'VND'),
  received_at TIMESTAMPTZ(6) NOT NULL
);
-- References are written only under the payment lock in the same local TX.
-- No raw provider response or payer personal data is stored.
