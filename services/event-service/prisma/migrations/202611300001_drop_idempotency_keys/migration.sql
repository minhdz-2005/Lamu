-- Event writes no longer take an Idempotency-Key (catalog §0: only
-- POST /events/{eventId}/reservations does). Duplicate submits are stopped by
-- the unique (organization_id, slug) constraint and by the DRAFT/PUBLISHED
-- status checks, so the replay store is dropped.
DROP TABLE IF EXISTS "idempotency_keys";
