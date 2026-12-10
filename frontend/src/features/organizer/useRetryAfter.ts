"use client";

import { useCallback, useEffect, useState } from "react";
import { retryDeadline, secondsLeft } from "./retryAfter";

/**
 * Keeps a write button disabled until Retry-After has passed, so the user
 * cannot hammer the Gateway (00 §4: no retry loop on 429) and cannot resend
 * into a snapshot that has not arrived yet (409 EVENT_NOT_READY).
 */
export function useRetryAfter() {
  const [deadline, setDeadline] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (deadline <= Date.now()) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= deadline) window.clearInterval(timer);
    }, 500);
    return () => window.clearInterval(timer);
  }, [deadline]);

  /** Records the error; returns true when it was a rate limit. */
  const hold = useCallback((error: unknown) => {
    const until = retryDeadline(error, Date.now());
    if (until) {
      setNow(Date.now());
      setDeadline(until);
    }
    return until > 0;
  }, []);

  const seconds = secondsLeft(deadline, now);
  return { hold, waiting: seconds > 0, seconds };
}
