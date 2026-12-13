import type { RequestOptions } from "./apiClient";
import { isIdentityUuid } from "./authMode";
import { ApiException } from "./errors";
import {
  cancellationNotice,
  cancellationRequest,
  type CancellationNotice,
  type SepayCancellation,
} from "./sepayCancellation";
import type { ReservationState } from "./types";

export interface HoldScope {
  mode: string;
  generation: string;
  slug: string;
  eventId: string;
}
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Transport = (path: string, options?: RequestOptions) => Promise<unknown>;
/** Reservation GET currently omits event_id; bind its items to this event's server catalog. */
export function reservationMatchesEvent(
  state: ReservationState & { event_id?: unknown },
  eventId: string,
  ticketTypeIds: readonly string[] | null,
) {
  if (state.event_id !== undefined) return state.event_id === eventId;
  return (
    !!ticketTypeIds &&
    state.items.length > 0 &&
    state.items.every(
      (item) =>
        isIdentityUuid(item.ticket_type_id) &&
        ticketTypeIds.includes(item.ticket_type_id),
    )
  );
}

export const holdPointerKey = (scope: HoldScope) =>
  `lamu.hold.${JSON.stringify([scope.mode, scope.generation, scope.slug, scope.eventId])}`;

export function createHoldGuard(
  scope: HoldScope,
  readScope: () => HoldScope | null,
) {
  let active = false;
  return {
    activate: () => {
      active = true;
    },
    deactivate: () => {
      active = false;
    },
    current: () => {
      const current = readScope();
      return (
        active &&
        current !== null &&
        holdPointerKey(scope) === holdPointerKey(current)
      );
    },
  };
}

export const releasedHoldMessage = (
  cancelIntent: boolean,
  paymentStatus: string | null,
) =>
  cancelIntent
    ? "Đã hủy giữ chỗ, chỗ đã được giải phóng."
    : paymentStatus === "FAILED"
      ? "Thanh toán thất bại, chỗ đã được giải phóng."
      : "Hết thời gian giữ chỗ. Chọn lại vé giúp bạn.";

export function readHoldPointer(store: Store, scope: HoldScope): string | null {
  try {
    const pointer = JSON.parse(store.getItem(holdPointerKey(scope)) ?? "null");
    return isIdentityUuid(scope.eventId) &&
      pointer?.eventId === scope.eventId &&
      isIdentityUuid(pointer?.reservationId)
      ? pointer.reservationId
      : null;
  } catch {
    return null;
  }
}

export function writeHoldPointer(
  store: Store,
  scope: HoldScope,
  reservationId: string,
) {
  if (!isIdentityUuid(scope.eventId) || !isIdentityUuid(reservationId)) return;
  store.setItem(
    holdPointerKey(scope),
    JSON.stringify({ reservationId, eventId: scope.eventId }),
  );
}

export function clearTerminalPointer(
  store: Store,
  scope: HoldScope,
  reservationId: string,
  status: string,
) {
  if (
    (status === "CONFIRMED" || status === "RELEASED") &&
    readHoldPointer(store, scope) === reservationId
  )
    store.removeItem(holdPointerKey(scope));
}

export async function restoreHold(
  store: Store,
  scope: HoldScope,
  current: () => boolean,
  transport: Transport,
) {
  if (!current()) return null;
  const reservationId = readHoldPointer(store, scope);
  if (!reservationId) return null;
  const state = (await transport(`/reservations/${reservationId}`, {
    generation: scope.generation,
  })) as ReservationState;
  return current() && readHoldPointer(store, scope) === reservationId
    ? { reservationId, state }
    : null;
}

/** One synchronous gate shared by checkout and cancellation (also reservation creation). */
export function createHoldActions(deps: {
  sepay: boolean;
  current: () => boolean;
  transport: Transport;
  sleep: (ms: number) => Promise<void>;
}) {
  let busy = false;
  async function run<T>(work: () => Promise<T>): Promise<T | null> {
    if (busy || !deps.current()) return null;
    busy = true;
    try {
      const value = await work();
      return deps.current() ? value : null;
    } finally {
      busy = false;
    }
  }
  async function retry404<T>(work: () => Promise<T>): Promise<T | null> {
    for (let attempt = 0; deps.current(); attempt++) {
      try {
        return await work();
      } catch (err) {
        if (!deps.current()) return null;
        if (
          !(err instanceof ApiException) ||
          err.status !== 404 ||
          attempt >= 2
        )
          throw err;
        await deps.sleep(300 * (attempt + 1));
      }
    }
    return null;
  }
  async function cancel(reservationId: string, confirmed: boolean) {
    if (deps.sepay && !confirmed) return null;
    return run(
      async (): Promise<{
        legacy: boolean;
        notice: CancellationNotice | null;
      }> => {
        if (!deps.sepay) {
          await deps.transport(`/reservations/${reservationId}`, {
            method: "DELETE",
          });
          return { legacy: true, notice: null };
        }
        try {
          const spec = cancellationRequest(reservationId);
          const result = (await retry404(() =>
            deps.transport(spec.path, spec.options),
          )) as SepayCancellation | null;
          return { legacy: false, notice: cancellationNotice(result?.outcome) };
        } catch (err) {
          return { legacy: false, notice: cancellationNotice(err) };
        }
      },
    );
  }
  return {
    run,
    cancel,
    retry404,
    get busy() {
      return busy;
    },
  };
}
