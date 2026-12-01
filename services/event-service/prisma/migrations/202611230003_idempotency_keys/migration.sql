-- Idempotency-Key replay store (scoped per user). Rows expire after 24 hours;
-- an expired key is deleted and reused by the next request that carries it.
CREATE TABLE "idempotency_keys" (
    "user_id" UUID NOT NULL,
    "key" VARCHAR(128) NOT NULL,
    "operation" VARCHAR(200) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "response_body" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("user_id","key")
);

CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys"("expires_at");

ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_key_check
  CHECK (key ~ '^[A-Za-z0-9._:-]{1,128}$');
ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_hash_check
  CHECK (request_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_expiry_check
  CHECK (expires_at > created_at);
