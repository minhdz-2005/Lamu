-- PAY-06 / BR-PAY-03: a final payment keeps its outcome. Defense in depth for
-- the application's conditional PENDING update; refunds stay in `refunds`.
CREATE FUNCTION payment_preserve_final_status() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'PENDING'
     AND (NEW.status IS DISTINCT FROM OLD.status
          OR NEW.failure_reason IS DISTINCT FROM OLD.failure_reason) THEN
    RAISE EXCEPTION 'payment status is final'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payments_final_status';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payments_preserve_final_status BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION payment_preserve_final_status();
