-- PostgreSQL checks/triggers complement the Prisma model (DEC-16/17).
-- Fail atomically on invalid existing rows; do not silently repair financial data.
BEGIN;

ALTER TABLE payments
  ADD CONSTRAINT payments_idempotency_reservation_check CHECK (idempotency_key = reservation_id),
  ADD CONSTRAINT payments_amount_check CHECK (amount > 0 AND amount <= 9999999999.99),
  ADD CONSTRAINT payments_currency_check CHECK (currency = 'VND'),
  ADD CONSTRAINT payments_status_check CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED'));

ALTER TABLE refunds
  ADD CONSTRAINT refunds_amount_check CHECK (amount > 0 AND amount <= 9999999999.99),
  ADD CONSTRAINT refunds_currency_check CHECK (currency = 'VND'),
  ADD CONSTRAINT refunds_status_check CHECK (status IN ('SUCCEEDED', 'FAILED')),
  ADD CONSTRAINT refunds_reason_check CHECK (char_length(reason) BETWEEN 1 AND 300);

ALTER TABLE outbox_events
  ADD CONSTRAINT outbox_payload_object_check CHECK (jsonb_typeof(payload) = 'object');

ALTER TABLE cancelled_events
  ADD CONSTRAINT cancelled_events_reason_check CHECK (char_length(cancelled_reason) BETWEEN 1 AND 300);

CREATE FUNCTION payment_touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.origin_message_id IS DISTINCT FROM OLD.origin_message_id THEN
    RAISE EXCEPTION 'Payment origin is immutable' USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE TRIGGER payments_touch_updated_at BEFORE UPDATE ON payments
FOR EACH ROW EXECUTE FUNCTION payment_touch_updated_at();

CREATE FUNCTION payment_preserve_outbox_snapshot() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id, NEW.event_id, NEW.event_type, NEW.aggregate_id, NEW.aggregate_type,
         NEW.payload, NEW.correlation_id, NEW.causation_id, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.id, OLD.event_id, OLD.event_type, OLD.aggregate_id, OLD.aggregate_type,
         OLD.payload, OLD.correlation_id, OLD.causation_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Payment outbox snapshot is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER outbox_preserve_snapshot BEFORE UPDATE ON outbox_events
FOR EACH ROW EXECUTE FUNCTION payment_preserve_outbox_snapshot();

COMMIT;
