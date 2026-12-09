"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { syncRegistrationDevice, type DeviceSyncResult } from "@/features/registration/device-actions";
import { PENDING_POLL_INTERVAL_MS, type DeviceRegistrationStatus } from "@/features/registration/device";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  /** Server-read status when the page loaded; the server decides again on every check. */
  initialStatus: Exclude<DeviceRegistrationStatus, "rejected">;
  messages: Messages;
  loginHref: string;
}>;

/**
 * Keeps the pending page in step with the request. While pending it asks the
 * server every few seconds (only while the page is visible); when the request
 * is approved the server signs this device in once and the dashboard opens.
 */
export function RegistrationDeviceWatcher({ initialStatus, messages, loginHref }: Props) {
  const copy = messages.onboarding;
  const [result, setResult] = useState<DeviceSyncResult | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    let active = true;
    const check = async () => {
      if (busy.current || document.visibilityState !== "visible") return;
      busy.current = true;
      try {
        const next = await syncRegistrationDevice();
        if (!active) return;
        setResult(next);
        // Full navigations so the new session cookies (or their absence) apply everywhere.
        if (next === "signedIn") window.location.replace("/");
        else if (next === "rejected" || next === "none") window.location.reload();
      } catch {
        if (active) setResult("retry");
      } finally {
        busy.current = false;
      }
    };

    // An approval (or an unknown request) is acted on at once; a pending one is checked periodically.
    if (initialStatus !== "pending") void check();
    const timer = window.setInterval(check, PENDING_POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [initialStatus]);

  if (result === "failed") {
    return (
      <>
        <p className="notice tone-warning" role="alert">{copy.pendingAutoSignInFailed}</p>
        <div className="form-actions registration-pending-actions">
          <Link className="btn primary" href={loginHref}>{copy.pendingContinueToLogin}</Link>
        </div>
      </>
    );
  }
  if (initialStatus === "approved" || result === "signedIn") {
    return <p className="notice tone-success" role="status" aria-live="polite">{copy.pendingSigningIn}</p>;
  }
  return (
    <>
      <p className="notice tone-info registration-pending-note" role="status" aria-live="polite">{copy.pendingWaiting}</p>
      {result === "retry" ? <p className="notice tone-warning registration-pending-note" role="status">{copy.pendingCheckFailed}</p> : null}
    </>
  );
}
