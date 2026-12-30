"use client";

import { useSyncExternalStore } from "react";
import { closesInMs, timeLeftMs, type WorkReport } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/** Checked more often than it changes, so no second is skipped. */
const TICK_MS = 250;
const everyTick = (changed: () => void) => {
  const timer = window.setInterval(changed, TICK_MS);
  return () => window.clearInterval(timer);
};
const second = () => Math.floor(Date.now() / 1000);

/** Hours only when there are any: 1:05:09, 29:58. */
function clockText(ms: number, locale: Locale): string {
  const seconds = Math.ceil(ms / 1000);
  const two = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2 });
  const hours = Math.floor(seconds / 3600);
  return [...(hours > 0 ? [new Intl.NumberFormat(locale).format(hours)] : []), two.format(Math.floor(seconds / 60) % 60), two.format(seconds % 60)].join(":");
}

/**
 * The time left of a task that has one (user request 2026-12-29), second by second. Once it is over: "Late!" and the
 * time left until the task closes by itself (user request 2026-12-30). It draws only itself, so nothing being typed on
 * the card is touched. Nothing for a task without a time.
 */
export function TaskCountdown({ report, locale, messages }: Readonly<{ report: WorkReport; locale: Locale; messages: Messages }>) {
  const copy = messages.monitor.work;
  // The server does not know the device's time: the numbers appear with the first moment on the device.
  const now = useSyncExternalStore(everyTick, second, () => null);
  const left = now === null ? null : timeLeftMs(report, now * 1000);
  if (now === null || left === null) return null;
  if (left > 0) {
    return (
      <div className="task-countdown" role="timer">
        <small>{copy.timeLeft}</small>
        <strong dir="ltr">{clockText(left, locale)}</strong>
      </div>
    );
  }
  const closes = closesInMs(report, now * 1000) ?? 0;
  return (
    <div className="task-countdown is-late">
      <span className="task-late" role="status">{copy.lateNow}</span>
      {closes > 0 ? <><small>{copy.closesIn}</small><strong dir="ltr" role="timer" aria-label={copy.closesIn}>{clockText(closes, locale)}</strong></>
        // A task is not closed while a request for a pause waits for an answer.
        : report.holds.requested ? null : <small>{copy.closesNow}</small>}
    </div>
  );
}
