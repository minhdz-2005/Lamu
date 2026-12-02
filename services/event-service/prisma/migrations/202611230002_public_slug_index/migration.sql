-- Public detail page looks events up by slug alone (GET /public/events/{slug}).
CREATE INDEX "events_slug_idx" ON "events"("slug");
