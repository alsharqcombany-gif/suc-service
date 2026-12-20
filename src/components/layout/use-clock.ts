"use client";

import { useEffect, useState } from "react";

/** The current time, updated every `intervalMs` while `enabled` (for a deadline shown on the page). */
export function useClock(intervalMs: number, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs, enabled]);
  return now;
}
