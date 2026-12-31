"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useRouter } from "@/components/offline/router";
import { fill, SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { BanIcon, KeyIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { RecoveryCodeButton } from "@/components/developer/recovery-code";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { refreshPage } from "@/components/layout/page-refresh";
import { refuseRecoveryAction } from "@/features/auth/recovery-actions";
import type { RecoveryRequest } from "@/features/auth/recovery-server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{ locale: Locale; messages: Messages; /** null: could not be read. */ requests: readonly RecoveryRequest[] | null; /** How often to look again; a reader without notifications gets no signal. */ pollMs?: number }>;

/**
 * Admin (Notifications, account requests) and Developer (Users page): people who asked for a password recovery code. One
 * press makes the code to send them (user decision 2026-12-27: nothing to confirm). A request stays until its code is
 * used, it is refused, or its 24 hours pass. Nothing shows while nobody asks.
 */
export function RecoveryRequests({ locale, messages, requests, pollMs }: Props) {
  const copy = messages.accountReview.recovery;
  const router = useRouter();
  // The notification's link marks its request.
  const wanted = useSearchParams().get("recovery");
  const toast = useToast();
  const [confirm, confirmNode] = useConfirm();
  const [refusing, setRefusing] = useState<string | null>(null);
  // A request arrives as a notification; its time can also run out.
  useLiveUpdates(["notifications", "accounts"], () => refreshPage(() => router.refresh()), { minGapMs: 1_000, liveMs: pollMs ?? 60_000, baseMs: pollMs ?? 30_000 });
  const time = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: SAUDI_TIME_ZONE });
  const at = (value: string) => time.format(new Date(value));

  async function refuse(request: RecoveryRequest) {
    if (!(await confirm({ title: copy.refuse, message: copy.refuseMessage, confirmLabel: copy.refuse, cancelLabel: messages.fleet.common.cancel, icon: <BanIcon /> }))) return;
    setRefusing(request.id);
    const result = await refuseRecoveryAction(request.id).catch(() => "failed" as const);
    setRefusing(null);
    toast.show(copy.results[result]);
    router.refresh();
  }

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
                  <small>{[request.role ? messages.navigation.roles[request.role] : null, request.username, fill(copy.askedAt, { time: at(request.askedAt) })].filter(Boolean).join(" · ")}</small>
                  {request.codeUntil ? <small>{fill(copy.codeUntil, { time: at(request.codeUntil) })}</small> : null}
                </div>
                {request.phone ? <a dir="ltr" className="num" href={`tel:${request.phone}`}>{request.phone}</a> : <span>{copy.noPhone}</span>}
                <div className="recovery-requests-actions">
                  <RecoveryCodeButton locale={locale} messages={messages} account={{ id: request.userId, name: request.name, identifier: request.username ?? request.phone ?? "—", phone: request.phone }}
                    className={`btn sm ${request.codeUntil ? "secondary" : "primary"}`} label={<><KeyIcon />{request.codeUntil ? copy.createAgain : copy.create}</>} disabled={refusing === request.id} onClosed={() => router.refresh()} />
                  <button type="button" className="btn danger sm" disabled={refusing === request.id} aria-busy={refusing === request.id || undefined} onClick={() => void refuse(request)}><BanIcon />{copy.refuse}</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : wanted ? <p className="notice" role="status">{copy.results.none}</p> : null}
      {toast.node}
      {confirmNode}
    </>
  );
}
