-- messaging.md §5: carry the X-Request-Id of the originating request so the
-- worker can set the AMQP correlation_id. Additive and nullable: rows written
-- before this migration (and rows from non-HTTP callers) have none.
ALTER TABLE "outbox_events" ADD COLUMN "correlation_id" UUID;
