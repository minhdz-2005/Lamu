# Constraints

Last reviewed: 2026-11-27

## Floor (always enforced, no setup required)
- No new suppression comments (`@ts-ignore`, `@ts-expect-error`, `eslint-disable`) without an entry in Exceptions.
- No unimplemented stubs (`throw new Error("Not implemented")`, empty `catch {}` swallowing failures silently).
- No skipped or deleted tests (`.skip`, `xit`, `xdescribe`) without documented reason.
- No secrets or credentials in tracked or untracked bare files (`env`, `.env`, keys, passwords).
- This file is not weakened to make a failing check pass.

## Enforced with commands

| Dimension | Rule | Checked by | Runs at |
|---|---|---|---|
| Contracts | All HTTP OpenAPI specs & event JSON Schemas valid | `npm run contracts:check` | every contract/backend change, CI |
| Workspace Build & Typecheck | Zero TypeScript errors across workspaces and tests | `npm run typecheck` | task end, CI |
| Backend / Contract Tests | Zero failing unit & contract tests | `npm test` | task end, CI |
| Formatting | Consistent Prettier formatting across backend & scripts | `npm run format:check` | task end, CI |
| Frontend Types | Zero TypeScript errors in `frontend/` | `npm --prefix frontend run typecheck` | every frontend change, CI |
| Frontend Unit Tests | Zero failing tests in `frontend/tests/*.test.ts` | `npm --prefix frontend test` | every frontend change, CI |
| Frontend Build | Clean Next.js production build | `npm --prefix frontend run build` | task end, CI |

## Measured, not yet enforced

| Metric | Today | Direction |
|---|---|---|
| Backend service implementation | Identity & Gateway implemented on `main`; Payment/Event/Registration/Notification in progress | Complete MUST services (`Stage 1` -> `Stage 6`) |
| Automated E2E concurrency suite | Planned (`200` concurrent reservations) | Add in integration milestone |

## Exceptions

| ID | Rule | Path | Reason | Owner | Expires |
|---|---|---|---|---|---|
| — | — | — | None active | — | — |
