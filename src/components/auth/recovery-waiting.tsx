"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

const CHECK_MS = 4_000;

/**
 * Shown on the device where the recovery code was accepted (2026-12-24): the number the person reads out to the Admin or
 * Developer who calls them. The page checks by itself and becomes the new password form once they have confirmed.
 */
export function RecoveryWaiting({ locale, messages, number, seconds }: Readonly<{ locale: Locale; messages: Messages["auth"]; number: string; seconds: number }>) {
  const copy = messages.recovery;
  const router = useRouter();
  const [left, setLeft] = useState(seconds);

  useEffect(() => {
    // Counted on this device from what the server said, so a wrong clock never shows a wrong time left.
    const until = Date.now() + seconds * 1000;
    const clock = window.setInterval(() => setLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000))), 1000);
    return () => window.clearInterval(clock);
  }, [seconds]);

  useEffect(() => {
    const check = () => { if (document.visibilityState === "visible") router.refresh(); };
    const timer = window.setInterval(check, CHECK_MS);
    // Back from the phone call: at once.
    document.addEventListener("visibilitychange", check);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", check); };
  }, [router]);

  const digits = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2 });
  return (
    <div className="recovery-code">
      <div className="recovery-code-value"><output dir="ltr" aria-label={`${copy.number}: ${number}`}>{number}</output></div>
      <p className="notice tone-warning" role="note">{copy.numberWarning}</p>
      <p className="notice" role="status">{copy.waiting}</p>
      <p className="recovery-code-left">{copy.waitingLeft.replace("{time}", `${digits.format(Math.floor(left / 60))}:${digits.format(left % 60)}`)}</p>
    </div>
  );
}
