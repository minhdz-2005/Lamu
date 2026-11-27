# Ma Trận Truy Vết Yêu Cầu — Payment Service

| Backlog ID | Business Rule / ADR | Endpoint / Event / Table | Kế hoạch Stage | Kiểm chứng chính |
|---|---|---|---|---|
| `PAY-01`, `PAY-27` | `BR-FMT-*`, `DEC-01..10`, `ADR-0009` | `payment.openapi.json`, 5 `*.v1.schema.json` | Stage 0 | `npm run contracts:check` |
| `PAY-02`, `PAY-17`, `PAY-20` | `BR-PAY-08`, `@lamu/runtime` | `/healthz`, `/readyz`, Config, Logging | Stage 1 | Unit + Boot smoke |
| `PAY-03` | `ADR-0001`, `DEC-01`, `DEC-03` | `payments`, `refunds`, `cancelled_events`, `processed_messages`, `outbox_events` | Stage 1 | Prisma migrate + schema check |
| `PAY-04` | `BR-PAY-01..07`, `BR-FMT-13..14` | Domain Money & State Machine, HMAC | Stage 1 | Jest domain unit suite |
| `PAY-05` | `BR-PAY-02`, `BR-ASY-03`, `DEC-03` | Consume `reservation.created.v1` -> `payment.checkout` | Stage 2 | DB + MQ idempotency test |
| `PAY-06`, `PAY-07` | `BR-PAY-03`, `BR-PAY-05`, `messaging.md` §9 | Mock Poller (`FOR UPDATE SKIP LOCKED`), `PaymentSucceeded` / auto-refund `RefundCompleted` | Stage 2 | Expiry race integration test |
| `PAY-08` | `BR-PAY-04`, `DEC-05` | `POST /internal/payments/{id}/simulate` | Stage 3 | HMAC valid/invalid/expired + 409 test |
| `PAY-09` | `catalog.md` §4 | `GET /internal/payments/{id}`, `GET /internal/payments/by-reservation/{id}` | Stage 3 | HTTP query & 404/400 tests |
| `PAY-10`, `PAY-11`, `PAY-19` | `BR-PAY-07`, `BR-RBAC-01..02`, `DEC-04`, `DEC-09`, `DEC-10` | `POST /internal/payments/{id}/refund` + Identity check (`EVENT`) | Stage 4 | Partial/full refund + 401/403/409/502 tests |
| `PAY-12`, `PAY-28` | `BR-PAY-06`, `DEC-03`, `DEC-08` | Consume `event.cancelled.v1` -> `payment.event-cancelled` | Stage 4 | Event cancellation & out-of-order race test |
| `PAY-13`, `PAY-14` | `BR-ASY-01..06`, `ADR-0008`, `DEC-07` | `luma.payment`, `luma.dead`, `1s->5s->25s` retry, DLQ | Stage 2 | Confirm + unroutable + DLQ routing test |
| `PAY-15`, `PAY-18` | `architecture.md` §5 | `Dockerfile`, `docker-compose.yml` | Stage 5 | Compose build & health probes |
| `PAY-16`, `PAY-29` | Toàn bộ MUST | E2E Saga & CI gates | Stage 6 | `npm run typecheck && npm test && npm run contracts:check` |
| `PAY-26` | `DEC-11`, `ADR-0007..0009` | Merge `origin/main` (`d538e33`), contracts, docs | Stage 0 | Workspace build + contract + unit checks |
