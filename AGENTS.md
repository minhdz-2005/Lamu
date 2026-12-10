# Lamu — Repository Agent & Engineering Rules

Read [CONSTRAINTS.md](CONSTRAINTS.md) before writing code. Do not weaken it to make a change pass.

## 1. Project Identity & Scope
- **Lamu** is a microservices-based event management and ticketing platform:
  - `gateway/` (`@lamu/gateway`): Single public HTTP ingress (`:8080`), JWT verification, routing, and API Composition.
  - `services/identity-service/` (`@lamu/identity`): Users, auth/refresh sessions, organizations, memberships, RBAC (`POST /internal/authorization/check`).
  - `services/event-service/` (`@lamu/event`): Event lifecycle (`DRAFT`, `PUBLISHED`, `CANCELLED`).
  - `services/registration-service/` (`@lamu/registration`): Ticket types, inventory locks (`SELECT ... FOR UPDATE`), reservations, registrations, tickets, check-in.
  - `services/payment-service/` (`@lamu/payment`): Mock payment settlement and automatic/ops refunds.
  - `services/notification-service/` (`@lamu/notification`): Async email jobs via RabbitMQ + Mailpit/SMTP.
  - `shared/contracts/` & `shared/libraries/runtime/` (`@lamu/runtime`): Versioned HTTP/event contracts and pure technical cross-cutting helpers.
  - `frontend/` (`@lamu/frontend`): Next.js App Router UI (`src/app/`, `src/features/`, `src/components/`, `src/lib/`).
- **Scope:** Implement **MUST** items in [docs/architecture.md](docs/architecture.md) §3.0 first. Do not implement **STRETCH** features unless explicitly requested.

## 2. Source of Truth
- Business rules (`BR-*`): [docs/business-rules.md](docs/business-rules.md)
- HTTP API contract & error codes: [docs/api/catalog.md](docs/api/catalog.md)
- RabbitMQ exchanges, routing keys, queues, DLQ: [docs/api/messaging.md](docs/api/messaging.md)
- Architecture boundaries & schemas: [docs/architecture.md](docs/architecture.md) and [docs/adr/README.md](docs/adr/README.md)
- UI conventions & feature specs: [docs/ui/00-conventions.md](docs/ui/00-conventions.md) and [docs/ui/README.md](docs/ui/README.md)

## 3. Hard Architecture Boundaries
1. **Database-per-Service ([ADR-0001](docs/adr/0001-database-per-service.md)):** Never query another service's database, share Prisma models/schemas, or add cross-service foreign keys. Reference external entities only by UUID.
2. **Backend Stack ([ADR-0007](docs/adr/0007-backend-tech-stack-nestjs-prisma.md)):** Backend services and Gateway use TypeScript + NestJS + Prisma in npm workspaces (`@lamu/*`).
3. **Gateway Ingress & Identity Forwarding (`BR-AUTH-01`, `BR-AUTH-06`):**
   - Frontend calls only the Gateway (`/api/...`), never internal service ports or `/internal/...`.
   - Gateway verifies HS256 JWT (requiring `sub` and `email` claims), **strips client-supplied identity headers**, and overwrites `X-User-Id`, `X-User-Email`, and `X-Request-Id`.
4. **RBAC (`BR-RBAC-01`, `BR-RBAC-02`):** Services never infer permissions locally; call Identity `POST /internal/authorization/check` using only the seeded permission codes.
5. **Concurrency & Saga Consistency (`BR-INV-*`, `BR-ASY-*`):**
   - Never perform HTTP, RabbitMQ, or SMTP calls while holding database row locks (`FOR UPDATE`).
   - Producers write `outbox_events` (`id BIGSERIAL`) in the **same** database transaction as domain changes.
   - Consumers deduplicate by `message_id` (`event_id`) in `processed_messages` within the **same** database transaction before `ack`.
   - Retry in-process `1s -> 5s -> 25s`, then `nack(requeue = false)` to `luma.dead` DLQ. Never `requeue = true`.

## 4. NestJS & TypeScript Coding Rules
- **Never use `import type` for classes injected by NestJS DI** (it erases decorator metadata at runtime).
- Run NestJS builds/apps via `tsc` or `nest`, never `tsx` for DI-enabled runtime entrypoints.
- Wire format (REST JSON & AMQP payloads): `snake_case`, UUID strings, RFC3339 UTC timestamps, decimal strings for money (`"150000.00"`).
- Keep `domain/` free of framework/ORM imports (`@prisma/client`, `express`, `amqplib`) so domain rules remain unit-testable without a database.

## 5. Security & Secrets
- Never commit `env`, `.env`, `.env.local`, or plaintext credentials/keys. Only `.env.example` belongs in git.
- Never leak raw stack traces, internal error objects, or secrets in API responses or logs.

## 6. Verification Commands
- Contracts: `npm run contracts:check`
- Root workspace build/typecheck/tests: `npm run typecheck && npm test`
- Frontend check: `npm --prefix frontend run typecheck && npm --prefix frontend test && npm --prefix frontend run build`
