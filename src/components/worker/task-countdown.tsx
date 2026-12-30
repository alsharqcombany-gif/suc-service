"use client";

import { useSyncExternalStore } from "react";
import { timeLeftMs, type WorkReport } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/** Checked more often than it changes, so no second is skipped. */
const TICK_MS = 250;
const everyTick = (changed: () => void) => {
  const timer = window.setInterval(changed, TICK_MS);
  return () => window.clearInterval(timer);
};
const second = () => Math.floor(Date.now() / 1000);

/**
 * The time left of a task that has one (user request 2026-12-29), second by second, and "Late!" in its place once it is
 * over. It draws only itself, so nothing being typed on the card is touched. Nothing for a task without a time.
 */
export function TaskCountdown({ report, locale, messages }: Readonly<{ report: WorkReport; locale: Locale; messages: Messages }>) {
  // The server does not know the device's time: the numbers appear with the first moment on the device.
  const now = useSyncExternalStore(everyTick, second, () => null);
  const left = now === null ? null : timeLeftMs(report, now * 1000);
  if (left === null) return null;
  if (left === 0) return <strong className="task-countdown is-late" role="status">{messages.monitor.work.lateNow}</strong>;
  const seconds = Math.ceil(left / 1000);
  const two = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2 });
  const hours = Math.floor(seconds / 3600);
  const clock = [...(hours > 0 ? [new Intl.NumberFormat(locale).format(hours)] : []), two.format(Math.floor(seconds / 60) % 60), two.format(seconds % 60)].join(":");
  return (
    <div className="task-countdown" role="timer">
      <small>{messages.monitor.work.timeLeft}</small>
      <strong dir="ltr">{clock}</strong>
    </div>
  );
}
