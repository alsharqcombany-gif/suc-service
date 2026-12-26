"use client";

import { useEffect, useState } from "react";
import { fill } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, CheckIcon, PlusIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { createRecoveryCodeAction } from "@/features/auth/recovery-actions";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{ locale: Locale; messages: Messages; account: Readonly<{ id: string; name: string; identifier: string }> }>;

/**
 * Admin (account requests) or Developer (Users page): makes a one-time password recovery code for one
 * account and shows it once, with the time left and what the person does with it. Nobody else sees or sets the password.
 */
export function RecoveryCodeButton({ locale, messages, account }: Props) {
  const copy = messages.developerPage.recovery;
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Counted from this device's clock when the answer arrived, so a wrong clock never shows a wrong time left.
  const [issued, setIssued] = useState<{ code: string; until: number } | null>(null);
  const [now, setNow] = useState(0);
  const titleId = `recovery-${account.id}`;

  useEffect(() => {
    if (!issued) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [issued]);

  function close() {
    setOpen(false);
    setIssued(null);
    setError(null);
  }

  async function create() {
    setBusy(true);
    setError(null);
    const result = await createRecoveryCodeAction(account.id).catch(() => ({ ok: false, error: "failed" }) as const);
    setBusy(false);
    if (!result.ok) return setError(copy.errors[result.error]);
    const at = Date.now();
    setNow(at);
    setIssued({ code: result.code, until: at + result.seconds * 1000 });
  }

  const left = issued ? Math.max(0, Math.ceil((issued.until - now) / 1000)) : 0;
  const time = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2 });
  const over = issued !== null && left === 0;
  const spaced = issued ? `${issued.code.slice(0, 4)} ${issued.code.slice(4)}` : "";

  return (
    <>
      <button type="button" className="btn secondary sm" onClick={() => setOpen(true)}>{copy.button}</button>
      <FleetModal open={open} onClose={close} titleId={titleId} title={copy.title} description={fill(copy.description, { name: account.name, identifier: account.identifier })} busy={busy}>
        <div className="recovery-code">
          {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
          {issued ? (
            <>
              <div className={`recovery-code-value${over ? " is-over" : ""}`}>
                <output dir="ltr" aria-label={`${copy.code}: ${spaced}`}>{spaced}</output>
                <button type="button" className="btn secondary compact" disabled={over} onClick={() => { void navigator.clipboard?.writeText(issued.code).then(() => toast.show(copy.copied), () => undefined); }}>{copy.copy}</button>
              </div>
              <p className={`notice ${over ? "tone-danger" : ""}`} role={over ? "alert" : undefined}>{over ? copy.expired : fill(copy.expiresIn, { time: `${time.format(Math.floor(left / 60))}:${time.format(left % 60)}` })}</p>
              <ol>{copy.steps.map((step) => <li key={step}>{step}</li>)}</ol>
              <p className="notice tone-warning" role="note">{copy.warning}</p>
            </>
          ) : <p className="notice tone-warning" role="note">{copy.confirm}</p>}
          <ModalActions>
            {!issued || over ? <button type="button" className="btn primary" onClick={() => void create()} disabled={busy} aria-busy={busy || undefined}><PlusIcon />{busy ? copy.creating : copy.create}</button> : null}
            <button type="button" className="btn secondary" onClick={close} disabled={busy}>{issued ? <CheckIcon /> : <CancelIcon />}{issued ? copy.close : copy.cancel}</button>
          </ModalActions>
        </div>
      </FleetModal>
      {toast.node}
    </>
  );
}
