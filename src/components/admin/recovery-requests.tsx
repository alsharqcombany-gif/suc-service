"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { fill, SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { BanIcon, CancelIcon, CheckIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { refreshPage } from "@/components/layout/page-refresh";
import { confirmRecoveryAction } from "@/features/auth/recovery-actions";
import type { RecoveryRequest } from "@/features/auth/recovery-server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{ locale: Locale; messages: Messages; /** null: could not be read. */ requests: readonly RecoveryRequest[] | null; /** How often to look again; a reader without notifications gets no signal. */ pollMs?: number }>;

/**
 * Admin (Notifications, account requests) and Developer (Users page), above the registration requests: people who typed their recovery code and wait for a
 * confirmation. The manager calls the registered phone and types the number the person reads out; the number itself is
 * never shown here. Nothing shows while nobody waits.
 */
export function RecoveryRequests({ locale, messages, requests, pollMs }: Props) {
  const copy = messages.accountReview.recovery;
  const router = useRouter();
  const wanted = useSearchParams().get("recovery");
  const toast = useToast();
  // The notification's link opens its request, also when this page was already open.
  const [openId, setOpenId] = useState<string | null>(wanted);
  const [followed, setFollowed] = useState(wanted);
  if (followed !== wanted) {
    setFollowed(wanted);
    if (wanted) setOpenId(wanted);
  }
  const close = () => {
    setOpenId(null);
    const url = new URL(window.location.href);
    if (!url.searchParams.has("recovery")) return;
    url.searchParams.delete("recovery");
    window.history.replaceState(null, "", url);
  };
  // A recovery arrives as a notification; its time can also run out.
  useLiveUpdates(["notifications", "accounts"], () => refreshPage(() => router.refresh()), { minGapMs: 1_000, liveMs: pollMs ?? 60_000, baseMs: pollMs ?? 30_000 });
  const time = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: SAUDI_TIME_ZONE });

  if (requests === null) return <p className="notice tone-danger" role="alert">{copy.unavailable}</p>;
  return (
    <>
      {requests.length > 0 ? (
        <section className="recovery-requests" aria-labelledby="recovery-requests-title">
          <h2 id="recovery-requests-title">{copy.title}</h2>
          <p>{copy.hint}</p>
          <ul>
            {requests.map((request) => (
              <li key={request.id} className={wanted === request.id ? "is-wanted" : undefined}>
                <div>
                  <strong>{request.name}</strong>
                  <small>{[request.role ? messages.navigation.roles[request.role] : null, request.username, fill(copy.askedAt, { time: time.format(new Date(request.askedAt)) })].filter(Boolean).join(" · ")}</small>
                </div>
                {request.phone ? <a dir="ltr" className="num" href={`tel:${request.phone}`}>{request.phone}</a> : <span>{copy.noPhone}</span>}
                <ConfirmButton messages={messages} request={request} open={openId === request.id} onOpen={() => setOpenId(request.id)} onClose={close} onDone={(text) => { toast.show(text); router.refresh(); }} />
              </li>
            ))}
          </ul>
        </section>
      ) : wanted ? <p className="notice" role="status">{copy.results.none}</p> : null}
      {toast.node}
    </>
  );
}

function ConfirmButton({ messages, request, open, onOpen, onClose, onDone }: Readonly<{ messages: Messages; request: RecoveryRequest; open: boolean; onOpen: () => void; onClose: () => void; onDone: (text: string) => void }>) {
  const copy = messages.accountReview.recovery;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, confirmNode] = useConfirm();
  const number = useRef<HTMLInputElement>(null);
  const titleId = `recovery-confirm-${request.id}`;

  useEffect(() => { if (error) number.current?.select(); }, [error]);

  function close() {
    onClose();
    setError(null);
  }

  async function answer(value: string | null) {
    setBusy(true);
    setError(null);
    const result = await confirmRecoveryAction(request.id, value).catch(() => "failed" as const);
    setBusy(false);
    // Still possible to try again; everything else ends this request.
    if (result === "wrong" || result === "failed" || result === "forbidden") return setError(copy.results[result]);
    close();
    onDone(copy.results[result]);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void answer(String(new FormData(event.currentTarget).get("number") ?? ""));
  }

  return (
    <>
      <button type="button" className="btn primary sm" onClick={onOpen}>{copy.open}</button>
      <FleetModal open={open} onClose={close} titleId={titleId} title={copy.dialogTitle} description={request.name} busy={busy}>
        <form className="recovery-code" onSubmit={submit}>
          {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
          <ol>
            <li>{request.phone ? copy.stepCall : copy.stepMeet} {request.phone ? <a dir="ltr" className="num" href={`tel:${request.phone}`}>{request.phone}</a> : null}</li>
            <li>{copy.stepAsk}</li>
          </ol>
          <p className="notice tone-warning" role="note">{copy.warning}</p>
          <label className="field">
            <span className="field-label">{copy.number}</span>
            <input ref={number} className="input recovery-code-input" name="number" dir="ltr" inputMode="numeric" autoComplete="off" maxLength={8} required />
          </label>
          <label className="recovery-spoke"><input type="checkbox" required /><span>{copy.spoke}</span></label>
          <ModalActions>
            <button type="submit" className="btn primary" disabled={busy} aria-busy={busy || undefined}><CheckIcon />{busy ? copy.confirming : copy.confirm}</button>
            <button type="button" className="btn danger" disabled={busy} onClick={() => void confirm({ title: copy.deny, message: copy.denyMessage, confirmLabel: copy.deny, cancelLabel: messages.fleet.common.cancel, icon: <BanIcon /> }).then((yes) => { if (yes) void answer(null); })}><BanIcon />{copy.deny}</button>
            <button type="button" className="btn secondary" disabled={busy} onClick={close}><CancelIcon />{messages.fleet.common.cancel}</button>
          </ModalActions>
        </form>
      </FleetModal>
      {confirmNode}
    </>
  );
}
