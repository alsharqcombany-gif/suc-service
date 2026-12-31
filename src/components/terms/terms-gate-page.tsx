"use client";

import { useEffect } from "react";
import type { Locale } from "@/i18n/config";
import type { TermsMessages } from "@/i18n/types";
import { stillPending, TermsGate } from "./terms-gate";

/** The window in place of a page: agreed, the page that was asked for opens. */
function openPage() {
  // A full load: nothing answered before the agreement is kept.
  if (window.location.pathname === "/agreement") window.location.replace("/");
  else window.location.reload();
}

export function TermsGatePage(props: Readonly<{ copy: TermsMessages["gate"]; locale: Locale; userId: string }>) {
  // Made just before the agreement was stored, and arrived after it: the page asked for opens.
  useEffect(() => { void stillPending().then((pending) => { if (pending === false) openPage(); }); }, []);
  return <TermsGate {...props} onAgreed={openPage} />;
}
