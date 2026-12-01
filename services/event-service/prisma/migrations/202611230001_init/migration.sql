-- Event Service initial schema: events + outbox_events.
-- Forward-only: rollback is a new migration or a tested backup restore.

-- CreateTable
CREATE TABLE "events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    "venue" JSONB NOT NULL DEFAULT '{}',
    "cancelled_reason" TEXT,
    "published_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    "version" BIGINT NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "event_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "aggregate_type" TEXT NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "producer" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claim_token" UUID,
    "lease_until" TIMESTAMPTZ(6),
    "last_attempt_at" TIMESTAMPTZ(6),
    "sent_at" TIMESTAMPTZ(6),
    "last_error_code" VARCHAR(64),
    "parked_at" TIMESTAMPTZ(6),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("event_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "events_organization_id_slug_key" ON "events"("organization_id", "slug");
CREATE INDEX "events_status_starts_at_idx" ON "events"("status", "starts_at");
CREATE INDEX "events_organization_id_starts_at_idx" ON "events"("organization_id", "starts_at");
CREATE INDEX "outbox_events_status_occurred_at_idx" ON "outbox_events"("status", "occurred_at");

-- Business rules enforced by the database (docs/business-rules.md BR-FMT-04..09, BR-FMT-15).
ALTER TABLE events ADD CONSTRAINT events_status_check
  CHECK (status IN ('DRAFT','PUBLISHED','CANCELLED'));
ALTER TABLE events ADD CONSTRAINT events_time_check CHECK (ends_at > starts_at);
ALTER TABLE events ADD CONSTRAINT events_slug_check
  CHECK (slug ~ '^[a-z0-9](-?[a-z0-9]){2,59}$');
ALTER TABLE events ADD CONSTRAINT events_title_check
  CHECK (char_length(btrim(title)) BETWEEN 1 AND 120);
ALTER TABLE events ADD CONSTRAINT events_description_check
  CHECK (char_length(btrim(description)) BETWEEN 1 AND 2000);
ALTER TABLE events ADD CONSTRAINT events_timezone_check
  CHECK (timezone = 'Asia/Ho_Chi_Minh');
ALTER TABLE events ADD CONSTRAINT events_venue_check
  CHECK (jsonb_typeof(venue) = 'object' AND (venue - 'name' - 'address') = '{}'::jsonb);
ALTER TABLE events ADD CONSTRAINT events_version_check CHECK (version > 0);
ALTER TABLE events ADD CONSTRAINT events_published_check
  CHECK (status = 'DRAFT' OR published_at IS NOT NULL OR status = 'CANCELLED');
ALTER TABLE events ADD CONSTRAINT events_cancelled_check
  CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL)
     AND (status = 'CANCELLED') = (cancelled_reason IS NOT NULL));
ALTER TABLE events ADD CONSTRAINT events_cancelled_reason_check
  CHECK (cancelled_reason IS NULL OR char_length(btrim(cancelled_reason)) BETWEEN 1 AND 300);

-- Outbox constraints mirror Identity M3 so the delivery worker can be shared in shape.
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_status_check
  CHECK (status IN ('PENDING','PROCESSING','SENT','PARKED'));
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_version_check CHECK (version > 0);
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_attempt_check CHECK (attempt_count >= 0);
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_claim_check CHECK (
  (status = 'PROCESSING' AND claim_token IS NOT NULL AND lease_until IS NOT NULL)
  OR (status <> 'PROCESSING' AND claim_token IS NULL AND lease_until IS NULL));
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_sent_check
  CHECK (sent_at IS NULL OR status = 'SENT');
CREATE INDEX outbox_events_due_idx ON outbox_events(next_attempt_at, occurred_at, event_id)
  WHERE status = 'PENDING';
CREATE INDEX outbox_events_reclaim_idx ON outbox_events(lease_until, event_id)
  WHERE status = 'PROCESSING';
