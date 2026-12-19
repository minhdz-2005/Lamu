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
  prepareCheckout,
  type CheckoutPreparationProgress,
} from "@/lib/checkoutReadiness";
import {
  isSepayCheckout,
  paymentProvider,
  submitCheckout,
} from "@/lib/sepayCheckout";
import type { CancellationNotice } from "@/lib/sepayCancellation";
import { ownedTicketsForEvent } from "@/lib/ownedTickets";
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
const CHECKOUT_NAVIGATION_WAIT_MS = 5000;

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
  const [checkoutProgress, setCheckoutProgress] =
    useState<CheckoutPreparationProgress | null>(null);
  const [checkoutNotice, setCheckoutNotice] = useState<string | null>(null);
  const [checkoutRetry, setCheckoutRetry] = useState(false);
  const [checkoutRedirecting, setCheckoutRedirecting] = useState(false);
  const [checkoutRecovery, setCheckoutRecovery] = useState(false);
  const checkoutNavigation = useRef<string | null>(null);
  const [checkoutExpired, setCheckoutExpired] = useState(false);
  const checkoutController = useRef<AbortController | null>(null);
  const checkoutTerminal = useRef<string | null>(null);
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

  const resetCheckout = () => {
    checkoutController.current?.abort();
    checkoutController.current = null;
    setCheckoutProgress(null);
    setCheckoutNotice(null);
    setCheckoutRetry(false);
    setCheckoutRedirecting(false);
    setCheckoutRecovery(false);
    checkoutNavigation.current = null;
    setPaying(false);
  };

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
    return ownedTicketsForEvent(mine, eventId);
  };

  // Tickets already held show on every visit, not only right after a payment.
  const [owned, setOwned] = useState<IssuedTicket[]>([]);
  const successKey = phase.kind === "success" ? phase.tickets.length : -1;
  useEffect(() => {
    if (!eventId || !isAuthenticated()) {
      setOwned([]);
      return;
    }
    let stale = false;
    collectTickets()
      .then((tickets) => {
        if (!stale) setOwned(tickets);
      })
      .catch(() => {
        // Best effort: the booking flow itself does not depend on this list.
      });
    return () => {
      stale = true;
    };
  }, [eventId, generation, successKey]);

  const applyState = async (id: string, state: ReservationState) => {
    if (!context.current()) return;
    if (activeReservation.current !== id) return;
    const previous = phaseRef.current;
    if (previous.kind === "held" && previous.reservation_id !== id) return;
    if (checkoutTerminal.current === id && state.status === "HELD") return;
    if (state.status === "CONFIRMED" || state.status === "RELEASED") {
      checkoutTerminal.current = id;
      resetCheckout();
    }
    if (state.status === "CONFIRMED") {
      setCheckoutNotice("Thanh toán đã được xác nhận, đang tải vé…");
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
      setCheckoutNotice(null);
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
    resetCheckout();
    checkoutTerminal.current = null;
    if (sepay && eventId) void restoreRef.current();
    else if (!sepay) setRestoring(false);
    return () => {
      context.deactivate();
      checkoutController.current?.abort();
      checkoutController.current = null;
      checkoutNavigation.current = null;
    };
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
  const heldExpiry = phase.kind === "held" ? phase.expires_at : null;
  useEffect(() => {
    setCheckoutExpired(false);
    if (!heldId || !heldExpiry || !sepay) return;
    let timer = 0;
    const expire = () => {
      if (
        !context.current() ||
        phaseRef.current.kind !== "held" ||
        phaseRef.current.reservation_id !== heldId ||
        checkoutTerminal.current === heldId
      )
        return;
      const remaining = msLeft(phaseRef.current.expires_at);
      if (remaining > 0) {
        timer = window.setTimeout(expire, Math.min(remaining, 2_147_483_647));
        return;
      }
      // The clock only stops checkout; reservation GET remains authoritative.
      resetCheckout();
      setCheckoutExpired(true);
      setCheckoutNotice(
        "Thời gian thanh toán đã hết. Đang chờ hệ thống xác nhận giữ chỗ.",
      );
    };
    expire();
    return () => window.clearTimeout(timer);
  }, [heldId, heldExpiry, context]);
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
        resetCheckout();
        checkoutTerminal.current = null;
        setCheckoutExpired(false);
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
      checkoutNavigation.current !== null ||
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
    const current = () => {
      const live = phaseRef.current;
      return (
        context.current() &&
        held.kind === "held" &&
        live.kind === "held" &&
        live.reservation_id === held.reservation_id &&
        activeReservation.current === held.reservation_id &&
        !cancelIntent.current &&
        checkoutTerminal.current !== held.reservation_id &&
        (live.payment_status === null || live.payment_status === "PENDING") &&
        msLeft(live.expires_at) > 0
      );
    };
    if (
      !sepay ||
      held.kind !== "held" ||
      confirming ||
      context.actions.busy ||
      checkoutNavigation.current !== null ||
      !current()
    )
      return;
    const manualRetry = checkoutRetry;
    setPaying(true);
    setBookingError(null);
    setCheckoutNotice(null);
    setCheckoutRetry(false);
    const controller = new AbortController();
    checkoutController.current = controller;
    try {
      await context.actions.run(async () => {
        // Preflight GET is separate from the helper's POST/wait readiness budget.
        if (manualRetry) {
          await recheck(held.reservation_id);
          if (!current()) return;
        }
        writeHoldPointer(
          window.sessionStorage,
          context.scope,
          held.reservation_id,
        );
        const result = await prepareCheckout(
          {
            work: (signal) =>
              request<unknown>("/payments/checkout", {
                method: "POST",
                body: { reservation_id: held.reservation_id },
                generation,
                signal,
              }),
            current,
            report: (progress) => {
              if (current() && !controller.signal.aborted)
                setCheckoutProgress(progress);
            },
          },
          controller.signal,
        );
        if (!current() || controller.signal.aborted) return;
        if (result.kind === "NOT_READY" || result.kind === "TIMEOUT") {
          setCheckoutNotice(
            result.kind === "TIMEOUT"
              ? "Chuẩn bị thanh toán quá thời gian chờ. Bấm thử lại để tiếp tục với giữ chỗ này."
              : "Thanh toán chưa sẵn sàng. Bấm thử lại để tiếp tục với giữ chỗ này.",
          );
          setCheckoutRetry(true);
          return;
        }
        if (result.kind === "ERROR") {
          if (
            result.error instanceof ApiException &&
            result.error.status === 409
          ) {
            await recheck(held.reservation_id);
            if (current())
              setCheckoutNotice(
                "Đã kiểm tra lại giữ chỗ. Nếu chưa thanh toán, bạn có thể thử mở SePay lại.",
              );
          } else setBookingError(describeError(result.error));
          return;
        }
        if (result.kind !== "READY") return;
        const checkout = result.value;
        if (
          !isSepayCheckout(checkout) ||
          checkout.reservation_id !== held.reservation_id ||
          msLeft(checkout.expires_at) <= 0
        ) {
          setBookingError({
            message: "Không mở được trang thanh toán SePay, thử lại.",
          });
          return;
        }
        if (!current() || controller.signal.aborted) return;
        setCheckoutRedirecting(true);
        setCheckoutProgress(null);
        checkoutNavigation.current = held.reservation_id;
        submitCheckout(checkout);
        // Keep the shared flight through navigation, but allow a bounded fallback
        // if the browser or provider leaves this page open.
        await new Promise<void>((resolve) => {
          const finish = () => {
            window.clearTimeout(timer);
            controller.signal.removeEventListener("abort", finish);
            resolve();
          };
          const timer = window.setTimeout(finish, CHECKOUT_NAVIGATION_WAIT_MS);
          controller.signal.addEventListener("abort", finish, { once: true });
          if (controller.signal.aborted) finish();
        });
        if (current() && !controller.signal.aborted) {
          setCheckoutNotice(
            "Trang SePay chưa mở? Kiểm tra lại giữ chỗ trước khi thử thanh toán lại.",
          );
          setCheckoutRecovery(true);
        }
      });
    } catch (err) {
      if (current() && !controller.signal.aborted) {
        checkoutNavigation.current = null;
        setCheckoutRedirecting(false);
        setCheckoutRecovery(false);
        if (manualRetry) setCheckoutRetry(true);
        setBookingError(describeError(err));
      }
    } finally {
      if (checkoutController.current === controller) {
        checkoutController.current = null;
        if (context.current()) {
          setCheckoutProgress(null);
          if (checkoutNavigation.current === null)
            setCheckoutRedirecting(false);
          setPaying(false);
        }
      }
    }
  };

  const recoverCheckout = async () => {
    const id = checkoutNavigation.current;
    if (!id || !context.current() || context.actions.busy) return;
    setSubmitting(true);
    setBookingError(null);
    try {
      await context.actions.run(async () => {
        await recheck(id);
        const live = phaseRef.current;
        if (
          !context.current() ||
          checkoutNavigation.current !== id ||
          checkoutTerminal.current === id ||
          activeReservation.current !== id ||
          live.kind !== "held" ||
          live.reservation_id !== id ||
          cancelIntent.current ||
          (live.payment_status !== null && live.payment_status !== "PENDING") ||
          msLeft(live.expires_at) <= 0
        )
          return;
        checkoutNavigation.current = null;
        setCheckoutRedirecting(false);
        setCheckoutRecovery(false);
        setCheckoutRetry(true);
        setCheckoutNotice(
          "Đã kiểm tra giữ chỗ. Bạn có thể thử thanh toán lại.",
        );
      });
    } catch (err) {
      if (context.current()) setBookingError(describeError(err));
    } finally {
      if (context.current()) setSubmitting(false);
    }
  };
  const recoverCheckoutRef = useRef(recoverCheckout);
  recoverCheckoutRef.current = recoverCheckout;
  useEffect(() => {
    let recoveryTimer = 0;
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || !context.current() || !checkoutNavigation.current)
        return;
      // End the navigation wait first so the shared flight is free for fresh GET.
      checkoutController.current?.abort();
      setCheckoutRecovery(true);
      recoveryTimer = window.setTimeout(() => {
        if (context.current()) void recoverCheckoutRef.current();
      }, 0);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.clearTimeout(recoveryTimer);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [context]);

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
    owned,
    cart,
    phase,
    bookingError,
    submitting,
    paying,
    checkoutProgress,
    checkoutNotice,
    checkoutRetry,
    checkoutRedirecting,
    checkoutRecovery,
    recoverCheckout,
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
    paymentBlocked:
      confirming ||
      cancelIntent.current ||
      checkoutExpired ||
      (heldId !== null && checkoutTerminal.current === heldId),
  };
}
