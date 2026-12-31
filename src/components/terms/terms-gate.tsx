"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useOffline, useSignOutGuard } from "@/components/offline/offline-provider";
import { signOut } from "@/features/auth/actions";
import { TERMS_VERSION } from "@/features/terms/content";
import { forgetCopies } from "@/features/offline/client/worker";
import type { Locale } from "@/i18n/config";
import type { TermsMessages } from "@/i18n/types";

/** Tells the browser's other tabs that the account has agreed. */
const AGREED_KEY = "suc-terms-agreed";

/** Whether the signed-in account must still agree; null: no answer, or nobody is signed in any more. */
export async function stillPending(): Promise<boolean | null> {
  try {
    const response = await fetch("/api/account/terms", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(10_000) });
    return response.ok ? ((await response.json()) as { pending: boolean }).pending : null;
  } catch {
    return null;
  }
}

/**
 * The agreement to the terms (user request 2026-12-30): over the whole screen, with no way to close it: agree, or
 * sign out (user request 2026-12-31).
 * It goes only when the server says that the agreement is stored, here or in another tab. This window is what the person
 * sees; what keeps an account out until then is the server (`authorize`) and the database (`request_app_role`).
 */
export function TermsGate({ copy, locale, userId, onAgreed }: Readonly<{ copy: TermsMessages["gate"]; locale: Locale; userId: string; onAgreed: () => void }>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const [state, setState] = useState<"ready" | "saving" | "failed" | "changed" | "signOutFailed">("ready");
  const offline = useOffline();
  const guard = useSignOutGuard();

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    // Not the link or the button: a key already on its way must not agree.
    heading.current?.focus();
  }, []);

  // The pages kept on the device for working without a connection would open without asking.
  useEffect(() => { void forgetCopies(userId).catch(() => {}); }, [userId]);

  const look = useCallback(async () => { if ((await stillPending()) === false) onAgreed(); }, [onAgreed]);
  useEffect(() => {
    const visible = () => { if (document.visibilityState === "visible") void look(); };
    const stored = (event: StorageEvent) => { if (event.key === AGREED_KEY) void look(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", look);
    window.addEventListener("storage", stored);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", look);
      window.removeEventListener("storage", stored);
    };
  }, [look]);

  async function agree() {
    if (state === "saving" || state === "changed") return;
    setState("saving");
    let status = 0;
    try {
      status = (await fetch("/api/account/terms", {
        method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: TERMS_VERSION }), signal: AbortSignal.timeout(20_000),
      })).status;
    } catch {
      // No answer. It may be stored all the same: pressing again, or the connection returning, finds out.
    }
    if (status === 200) {
      try { window.localStorage.setItem(AGREED_KEY, String(Date.now())); } catch { /* The other tabs ask when they are opened. */ }
      return onAgreed();
    }
    // A newer text, or no longer signed in: the page is opened again as it is now.
    if (status === 409 || status === 401) {
      setState("changed");
      window.setTimeout(() => window.location.reload(), 2_500);
      return;
    }
    setState("failed");
  }

  function leave(event: FormEvent<HTMLFormElement>) {
    // Without a connection the session cannot be ended. Said here: the page's own notice would be under this window.
    if (!navigator.onLine || offline?.state.online === false) {
      event.preventDefault();
      return setState("signOutFailed");
    }
    guard.onSubmit(event);
  }

  return (
    <>
    <dialog
      ref={dialog}
      className="terms-gate"
      aria-labelledby={titleId}
      onCancel={(event) => event.preventDefault()}
      onKeyDown={(event) => { if (event.key === "Escape") event.preventDefault(); }}
      // A browser may close it all the same (Back or Escape twice): it opens again at once.
      onClose={() => { if (dialog.current?.isConnected && !dialog.current.open) dialog.current.showModal(); }}
    >
      {/* Plain text and the buttons, nothing else (user, 2026-12-30): no logo, colour band, icon or box. */}
      <div className="terms-gate-text">
        <h1 id={titleId} ref={heading} tabIndex={-1}>{copy.title}</h1>
        {copy.lines.map((line) => <p key={line}>{line}</p>)}
        <p className="terms-gate-note"><strong>{copy.noteLabel}</strong> {copy.note}</p>
        <a className="terms-gate-read" href="/terms" target="_blank" rel="noopener">{copy.read}</a>
      </div>
      <footer className="terms-gate-foot">
        <p className="terms-gate-state" role="status">{state === "failed" ? copy.failed : state === "changed" ? copy.changed : state === "signOutFailed" ? copy.signOutFailed : null}</p>
        <button type="button" className="btn primary" onClick={() => void agree()} aria-busy={state === "saving" || undefined}>{state === "saving" ? copy.saving : copy.agree}</button>
        <form action={signOut} onSubmit={leave}>
          {/* The language of the page, for the sign-in page that follows. */}
          <input type="hidden" name="locale" value={locale} />
          {/* Off while agreeing: the message above goes then and this moves up, under the second press of a double press. */}
          <button type="submit" className="btn secondary" disabled={state === "saving"}>{copy.signOut}</button>
        </form>
      </footer>
    </dialog>
    {guard.node}
    </>
  );
}
