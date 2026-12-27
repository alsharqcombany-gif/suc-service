"use client";

import { useEffect, useState, type ReactNode } from "react";
import { fill } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, CheckIcon, PlusIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { createRecoveryCodeAction } from "@/features/auth/recovery-actions";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{ locale: Locale; messages: Messages; account: Readonly<{ id: string; name: string; identifier: string; /** The registered number to send it to, where it is known. */ phone?: string | null }>; /** The button's own text and icon, where it is not under a "recovery" heading (a request). */ label?: ReactNode; className?: string; disabled?: boolean; onClosed?: () => void }>;

/**
 * Admin (a request) or Developer (a request, or the Users page): one press makes a one-time
 * password recovery code for one account and shows it once (user decision 2026-12-27: no steps in between), with the time
 * left and what to do with it. Nobody else sees or sets the password.
 */
export function RecoveryCodeButton({ locale, messages, account, label, className = "btn secondary sm", disabled = false, onClosed }: Props) {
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
    onClosed?.();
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
      <button type="button" className={className} onClick={() => { setOpen(true); void create(); }} disabled={disabled}>{label ?? copy.button}</button>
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
              {account.phone ? <p>{copy.sendTo} <a dir="ltr" className="num" href={`tel:${account.phone}`}>{account.phone}</a></p> : null}
              <ol>{copy.steps.map((step) => <li key={step}>{step}</li>)}</ol>
              <p className="notice tone-warning" role="note">{copy.warning}</p>
            </>
          ) : busy ? <p className="notice" role="status">{copy.creating}</p> : null}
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
