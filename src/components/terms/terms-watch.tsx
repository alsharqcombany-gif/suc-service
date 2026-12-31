"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "@/components/offline/router";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { refreshPage } from "@/components/layout/page-refresh";
import { TERMS_EVENT } from "@/components/layout/shared-parts";
import { resumeOffline } from "@/features/offline/client/engine";
import type { Locale } from "@/i18n/config";
import type { TermsMessages } from "@/i18n/types";
import { stillPending, TermsGate } from "./terms-gate";

const ASK_MS = 60_000;
/** With a live connection the notification itself says when to look. */
const LIVE_ASK_MS = 3 * 60_000;

/**
 * On every page of a signed-in account: a page already open when agreement is asked for gets the window over it, without
 * signing in again. What was being typed under it is still there afterwards. Pages opened later are answered with the
 * window in their place (`proxy.ts`).
 */
export function TermsWatch({ copy, locale, userId }: Readonly<{ copy: TermsMessages["gate"]; locale: Locale; userId: string }>) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const agreements = useRef(0);
  const look = useCallback(async () => {
    const before = agreements.current;
    // An answer asked for before the agreement and arriving after it is out of date: it would bring the window back.
    if (await stillPending() && before === agreements.current) setPending(true);
  }, []);
  useLiveUpdates(["notifications"], look, { baseMs: ASK_MS, liveMs: LIVE_ASK_MS });
  useEffect(() => {
    window.addEventListener(TERMS_EVENT, look);
    return () => window.removeEventListener(TERMS_EVENT, look);
  }, [look]);
  const agreed = useCallback(() => {
    agreements.current += 1;
    setPending(false);
    resumeOffline();
    void refreshPage(() => router.refresh());
  }, [router]);
  return pending ? <TermsGate copy={copy} locale={locale} userId={userId} onAgreed={agreed} /> : null;
}
