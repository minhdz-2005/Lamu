"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { request } from "@/lib/apiClient";
import { useToast } from "@/components/Toast";
import { authMode } from "@/lib/authMode";
import { isAuthenticated, readSession, redirectToAuth } from "@/lib/auth";
import { ApiException, describeError } from "@/lib/errors";
import { msLeft } from "@/lib/format";
import { idKey } from "@/lib/idKey";
import {
  isSepayCheckout,
  paymentProvider,
  submitCheckout,
} from "@/lib/sepayCheckout";
import type { CancellationNotice } from "@/lib/sepayCancellation";
import {
  clearTerminalPointer,
  createHoldActions,
  createHoldGuard,
  releasedHoldMessage,
  reservationMatchesEvent,
  readHoldPointer,
  restoreHold,
  writeHoldPointer,
  type HoldScope,
} from "@/lib/unifiedHoldCancellation";
import type {
  IssuedTicket,
  MyTicket,
  ReservationCreateResult,
  ReservationState,
  AvailabilityItem,
} from "@/lib/types";
import type { BookingPhase } from "./BookingPanel";

type Cart = Record<string, number>;
const sepay = authMode === "real" && paymentProvider === "sepay";
const cartKey = (slug: string) => `luma.cart.${slug}`;

export function useEventBooking({
  slug,
  eventId,
  generation,
  refresh,
  availability,
}: {
  slug: string;
  eventId: string;
  generation: string;
  refresh: () => Promise<AvailabilityItem[] | null | void>;
  availability: AvailabilityItem[] | null;
}) {
  const toast = useToast();
  const availabilityRef = useRef(availability);
  availabilityRef.current = availability;
  const [cart, setCart] = useState<Cart>({});
  const [phase, setPhase] = useState<BookingPhase>({ kind: "cart" });
  const [bookingError, setBookingError] = useState<{ message: string } | null>(
    null,
  );
  const [submitting, setSubmitting] = useState(false);
  const [paying, setPaying] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<CancellationNotice | null>(null);
  const [restoring, setRestoring] = useState(sepay);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const keyRef = useRef<string | null>(null);
  const cancelIntent = useRef(false);
  const activeReservation = useRef<string | null>(null);
  const restoreFlight = useRef(false);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const latest = useRef<HoldScope | null>(null);
  const context = useMemo(() => {
    const scope = { mode: authMode, generation, slug, eventId };
    const guard = createHoldGuard(
      scope,
      () =>
        latest.current && {
          ...latest.current,
          generation: readSession().generation,
        },
    );
    const current = guard.current;
    const transport = (path: string, options = {}) =>
      request<unknown>(path, { ...options, generation });
    return {
      scope,
      ...guard,
      actions: createHoldActions({
        sepay,
        current,
        transport,
        sleep: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
      }),
    };
  }, [slug, eventId, generation]);
  latest.current = context.scope;

  useEffect(() => {
    if (!isAuthenticated()) return;
    try {
      setCart(JSON.parse(window.sessionStorage.getItem(cartKey(slug)) ?? "{}"));
    } catch {
      setCart({});
    }
  }, [slug]);

  const collectTickets = async (): Promise<IssuedTicket[]> => {
    const mine = await request<MyTicket[]>("/users/me/tickets", { generation });
    return mine
      .filter((ticket) => ticket.event_id === eventId)
      .map((ticket) => ({
        ticket_id: ticket.ticket_id,
        code: ticket.code,
        ticket_type_name: ticket.ticket_type_name,
        status: ticket.status,
      }));
  };

  const applyState = async (id: string, state: ReservationState) => {
    if (!context.current()) return;
    if (activeReservation.current !== id) return;
    const previous = phaseRef.current;
    if (previous.kind === "held" && previous.reservation_id !== id) return;
    if (state.status === "CONFIRMED") {
      const tickets = await collectTickets();
      if (!context.current() || activeReservation.current !== id) return;
      clearTerminalPointer(
        window.sessionStorage,
        context.scope,
        id,
        state.status,
      );
      keyRef.current = null;
      setCart({});
      window.sessionStorage.removeItem(cartKey(slug));
      phaseRef.current = { kind: "success", tickets };
      setPhase(phaseRef.current);
      setNotice(null);
      void refreshRef.current();
    } else if (state.status === "RELEASED") {
      clearTerminalPointer(
        window.sessionStorage,
        context.scope,
        id,
        state.status,
      );
      keyRef.current = null;
      phaseRef.current = {
        kind: "failed",
        cancelled: cancelIntent.current,
        message: releasedHoldMessage(
          cancelIntent.current,
          state.payment_status,
        ),
      };
      setPhase(phaseRef.current);
      setNotice(null);
      void refreshRef.current();
    } else if (previous.kind !== "success" && previous.kind !== "failed") {
      phaseRef.current = {
        kind: "held",
        reservation_id: id,
        expires_at: state.expires_at,
        total_amount: state.total_amount,
        currency:
          previous.kind === "held"
            ? previous.currency
            : (availabilityRef.current?.find(
                (item) =>
                  item.ticket_type_id === state.items[0]?.ticket_type_id,
              )?.currency ?? "VND"),
        payment_status: state.payment_status,
        slow: msLeft(state.expires_at) <= -10_000,
      };
      setPhase(phaseRef.current);
      setCart(
        Object.fromEntries(
          state.items.map((item) => [item.ticket_type_id, item.quantity]),
        ),
      );
    }
  };

  const restore = async () => {
    if (!context.current() || !eventId || restoreFlight.current) return;
    restoreFlight.current = true;
    setRestoring(true);
    setRestoreFailed(false);
    try {
      activeReservation.current = readHoldPointer(
        window.sessionStorage,
        context.scope,
      );
      const saved = await restoreHold(
        window.sessionStorage,
        context.scope,
        context.current,
        (path, options) => request(path, options),
      );
      if (!context.current()) return;
      if (saved) {
        if (
          !reservationMatchesEvent(
            saved.state,
            eventId,
            availabilityRef.current?.map((item) => item.ticket_type_id) ?? null,
          )
        ) {
          throw new Error(
            "Chưa xác minh được giữ chỗ thuộc sự kiện này. Tải lại kho vé rồi kiểm tra lại giữ chỗ.",
          );
        }
        await applyState(saved.reservationId, saved.state);
      }
      if (context.current()) {
        setRestoring(false);
        setBookingError(null);
      }
    } catch (err) {
      if (context.current()) {
        setBookingError(describeError(err));
        setRestoreFailed(true);
      }
      // Keep the pointer and block duplicate reservation creation until GET succeeds.
    } finally {
      restoreFlight.current = false;
    }
  };
  const restoreRef = useRef(restore);
  restoreRef.current = restore;

  useEffect(() => {
    context.activate();
    if (sepay && eventId) void restoreRef.current();
    else if (!sepay) setRestoring(false);
    return context.deactivate;
  }, [context, eventId]);

  const recheck = async (id: string) => {
    const state = await request<ReservationState>(`/reservations/${id}`, {
      generation,
    });
    if (
      context.current() &&
      phaseRef.current.kind === "held" &&
      phaseRef.current.reservation_id === id
    )
      await applyState(id, state);
    return state.status;
  };
  const recheckRef = useRef(recheck);
  recheckRef.current = recheck;
  const heldId = phase.kind === "held" ? phase.reservation_id : null;
  useEffect(() => {
    if (!heldId) return;
    let stopped = false,
      timer = 0,
      delay = 2000;
    const poll = async () => {
      if (stopped || !context.current()) return;
      try {
        const status = await recheckRef.current(heldId);
        if (status !== "HELD") return;
        delay = 2000;
      } catch (err) {
        if (!stopped && context.current()) setBookingError(describeError(err));
        delay = Math.min(delay * 2, 10_000);
      }
      if (!stopped && context.current()) timer = window.setTimeout(poll, delay);
    };
    timer = window.setTimeout(poll, delay);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [heldId, context]);

  const reserve = async () => {
    if (
      !context.current() ||
      !eventId ||
      restoring ||
      phaseRef.current.kind === "held"
    )
      return;
    if (!isAuthenticated()) {
      window.sessionStorage.setItem(cartKey(slug), JSON.stringify(cart));
      redirectToAuth(`/events/${slug}`);
      return;
    }
    // Also check storage synchronously: restoration and clicks cannot create a second hold.
    if (sepay && readHoldPointer(window.sessionStorage, context.scope)) {
      void restore();
      return;
    }
    const items = Object.entries(cart)
      .filter(([, quantity]) => quantity > 0)
      .map(([ticket_type_id, quantity]) => ({ ticket_type_id, quantity }));
    if (!items.length || context.actions.busy) return;
    setSubmitting(true);
    setBookingError(null);
    try {
      await context.actions.run(async () => {
        keyRef.current ??= idKey();
        const created = await request<ReservationCreateResult>(
          `/events/${eventId}/reservations`,
          {
            method: "POST",
            body: { items },
            headers: { "Idempotency-Key": keyRef.current },
            generation,
          },
        );
        if (!context.current()) return;
        setNotice(null);
        cancelIntent.current = false;
        if ("registration_id" in created) {
          activeReservation.current = null;
          phaseRef.current = { kind: "success", tickets: created.tickets };
          keyRef.current = null;
          setCart({});
          window.sessionStorage.removeItem(cartKey(slug));
          setPhase(phaseRef.current);
          toast.push("Bạn đã có vé miễn phí.", "success");
        } else {
          activeReservation.current = created.reservation_id;
          phaseRef.current = {
            kind: "held",
            ...created,
            payment_status: "PENDING",
            slow: false,
          };
          setPhase(phaseRef.current);
          if (sepay)
            writeHoldPointer(
              window.sessionStorage,
              context.scope,
              created.reservation_id,
            );
        }
      });
    } catch (err) {
      if (!context.current()) return;
      setBookingError(describeError(err));
      if (
        err instanceof ApiException &&
        ["SOLD_OUT", "SALES_CLOSED"].includes(err.code)
      ) {
        keyRef.current = null;
        const rows = await refreshRef.current();
        if (!context.current()) return;
        if (err.code === "SOLD_OUT")
          setCart((previous) =>
            Object.fromEntries(
              Object.entries(previous).map(([id, qty]) => {
                const available =
                  (rows ?? availabilityRef.current)?.find(
                    (item) => item.ticket_type_id === id,
                  )?.available ?? 0;
                return [id, Math.max(0, Math.min(10, qty, available))];
              }),
            ),
          );
      }
    } finally {
      if (context.current()) setSubmitting(false);
    }
  };

  const cancelHold = async () => {
    const held = phaseRef.current;
    if (
      held.kind !== "held" ||
      context.actions.busy ||
      !context.current() ||
      notice?.retry === false
    )
      return;
    if (sepay && !confirming) {
      setConfirming(true);
      return;
    }
    setSubmitting(true);
    setBookingError(null);
    if (sepay) cancelIntent.current = true;
    try {
      const result = await context.actions.cancel(
        held.reservation_id,
        confirming,
      );
      if (
        !context.current() ||
        phaseRef.current.kind !== "held" ||
        phaseRef.current.reservation_id !== held.reservation_id ||
        !result
      )
        return;
      if (result.legacy) {
        activeReservation.current = null;
        phaseRef.current = { kind: "cart" };
        setPhase({ kind: "cart" });
        toast.push("Đã hủy giữ chỗ.", "success");
        keyRef.current = null;
        void refreshRef.current();
      } else {
        setNotice(result.notice);
        await recheck(held.reservation_id);
      }
    } catch (err) {
      if (!context.current()) return;
      if (!sepay && err instanceof ApiException && err.code === "CONFLICT")
        await recheck(held.reservation_id).catch((error) => {
          if (context.current()) setBookingError(describeError(error));
        });
      else setBookingError(describeError(err));
    } finally {
      if (context.current()) {
        setSubmitting(false);
        setConfirming(false);
      }
    }
  };

  const paySepay = async () => {
    const held = phaseRef.current;
    if (
      !sepay ||
      held.kind !== "held" ||
      confirming ||
      cancelIntent.current ||
      context.actions.busy ||
      !context.current()
    )
      return;
    setPaying(true);
    setBookingError(null);
    try {
      await context.actions.run(async () => {
        writeHoldPointer(
          window.sessionStorage,
          context.scope,
          held.reservation_id,
        );
        const checkout = await context.actions.retry404(() =>
          request<unknown>("/payments/checkout", {
            method: "POST",
            body: { reservation_id: held.reservation_id },
            generation,
          }),
        );
        if (
          !context.current() ||
          phaseRef.current.kind !== "held" ||
          phaseRef.current.reservation_id !== held.reservation_id
        )
          return;
        if (
          !isSepayCheckout(checkout) ||
          checkout.reservation_id !== held.reservation_id
        ) {
          setBookingError({
            message: "Không mở được trang thanh toán SePay, thử lại.",
          });
          return;
        }
        submitCheckout(checkout);
      });
    } catch (err) {
      if (context.current()) setBookingError(describeError(err));
    } finally {
      if (context.current()) setPaying(false);
    }
  };

  const checkAgain = async () => {
    if (context.actions.busy) return;
    if (restoring) {
      await restore();
      return;
    }
    if (phaseRef.current.kind !== "held") return;
    try {
      await recheck(phaseRef.current.reservation_id);
    } catch (err) {
      if (context.current()) setBookingError(describeError(err));
    }
  };
  const setQty = (id: string, quantity: number) => {
    if (phaseRef.current.kind === "held" || restoring || context.actions.busy)
      return;
    keyRef.current = null;
    setCart((prev) => ({ ...prev, [id]: quantity }));
    setPhase({ kind: "cart" });
  };
  return {
    cart,
    phase,
    bookingError,
    submitting,
    paying,
    confirming,
    notice,
    restoring,
    restoreFailed,
    reserve,
    cancelHold,
    paySepay,
    checkAgain,
    setQty,
    dismissConfirmation: () => {
      if (!context.actions.busy) setConfirming(false);
    },
    paymentBlocked: confirming || cancelIntent.current,
  };
}
