-- PAY-23 / ADR-0012 DEC-41: SePay sandbox provider. Additive only: existing
-- payments stay 'mock', existing refunds keep their status.
ALTER TABLE "payments"
  ADD COLUMN "provider" VARCHAR(16) NOT NULL DEFAULT 'mock',
  ADD COLUMN "provider_order_ref" VARCHAR(64),
  ADD COLUMN "provider_order_id" VARCHAR(128),
  ADD COLUMN "provider_payment_method" VARCHAR(32),
  ADD COLUMN "provider_paid_at" VARCHAR(32),
  ADD COLUMN "checkout_started_at" TIMESTAMPTZ(6),
  ADD COLUMN "provider_checked_at" TIMESTAMPTZ(6);

CREATE UNIQUE INDEX "payments_provider_order_ref_key" ON "payments"("provider_order_ref");

-- Reconciler scan: pending payments, least recently polled first.
CREATE INDEX "payments_pending_poll_idx" ON "payments"("provider_checked_at", "id")
  WHERE ((status)::text = 'PENDING'::text);

ALTER TABLE payments
  ADD CONSTRAINT payments_provider_check CHECK (provider IN ('mock', 'sepay')),
  ADD CONSTRAINT payments_sepay_order_check
    CHECK (provider <> 'sepay' OR provider_order_ref IS NOT NULL);

-- DEC-40: SePay has no refund API; a refund waits for ops as PENDING_MANUAL.
ALTER TABLE refunds DROP CONSTRAINT refunds_status_check;
ALTER TABLE refunds
  ADD CONSTRAINT refunds_status_check CHECK (status IN ('SUCCEEDED', 'FAILED', 'PENDING_MANUAL'));
