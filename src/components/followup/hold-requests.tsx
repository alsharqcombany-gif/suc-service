"use client";

import { VoiceNote } from "@/components/media/voice-note";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters } from "@/components/fleet/format";
import { useToast } from "@/components/fleet/toast";
import { Card } from "@/components/layout/card";
import { useFocusTarget } from "@/components/layout/focus-target";
import { DASHBOARD_PAGE_SIZE, LoadMoreButton, useLoadMore } from "@/components/layout/load-more";
import { refreshNavBadges } from "@/components/layout/nav-badges";
import { useViewOnly } from "@/components/layout/view-only";
import { decideHoldRequest } from "@/features/work/hold-actions";
import type { HoldRequest } from "@/features/work/holds";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

/**
 * Workers' requests to pause their task for one of higher priority (user request 2026-12-20), on the Admin and
 * Follow-up dashboards; a notification opens its request here (`?hold=`). Nothing is shown when
 * there is nothing to decide. `requests` null: they could not be loaded.
 */
export function HoldRequestsCard({ locale, messages, requests }: Readonly<{ locale: Locale; messages: Messages; requests: HoldRequest[] | null }>) {
  const tx = useContentText();
  const copy = messages.operations.holdQueue;
  const format = formatters(locale);
  const router = useRouter();
  const toast = useToast();
  const viewOnly = useViewOnly();
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const rows = requests ?? [];
  const focusId = useFocusTarget("hold", rows);
  const list = useLoadMore(rows, DASHBOARD_PAGE_SIZE, null, focusId ? rows.findIndex((row) => row.id === focusId) : -1);

  function decide(request: HoldRequest, approve: boolean) {
    startTransition(async () => {
      const result = await decideHoldRequest(request.id, approve).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (result.ok) {
        setError(null);
        toast.show(approve ? copy.approved : copy.rejected);
        refreshNavBadges();
      } else {
        setError({ id: request.id, message: messages.operations.hold.errors[result.error] });
      }
      router.refresh();
    });
  }

  return (
    <>
      {requests === null || rows.length > 0 || error ? (
        <Card span compact titleId="hold-requests-title" aria-labelledby="hold-requests-title" description={copy.description}
          title={<>{copy.title}{rows.length > 0 ? <span className="status tone-warning no-dot">{format.number(rows.length)}</span> : null}</>}>
          {requests === null ? <p className="notice tone-warning" role="status">{copy.loadError}</p> : null}
          {/* The refused request may have left the list meanwhile (decided elsewhere, or the task finished). */}
          {error && !rows.some((row) => row.id === error.id) ? <p className="notice tone-danger" role="alert">{error.message}</p> : null}
          <ul className="admin-escalation-list" id="hold-requests-list">
            {list.visible.map((request) => (
              <li key={request.id} data-focus={`hold:${request.id}`} className={request.id === focusId ? "is-focused" : undefined}>
                <div>
                  <strong><bdi>{request.worker}</bdi></strong>
                  <small>{[request.assigned ? messages.notificationsCenter.categories.tasks : null, tx(request.task), request.vehicle, tx(request.branch)].filter(Boolean).join(" · ")}</small>
                  <strong>{request.openEnded ? messages.operations.hold.openEnded : messages.operations.hold.quarter}</strong>
                  <span dir="auto">{fill(messages.operations.hold.reasonLine, { reason: tx(request.reason) })}</span>
                  <VoiceNote url={request.voiceUrl} gone={request.voiceGone} label={messages.faults.report.voice} messages={messages} />
                  <small>{fill(copy.requestedAt, { time: format.dateTime(request.requestedAt) })} · {fill(copy.used, { count: format.number(request.count), minutes: format.number(request.minutes) })}</small>
                  {error?.id === request.id ? <small className="notice tone-danger" role="alert">{error.message}</small> : null}
                </div>
                {viewOnly ? null : (
                  <span className="assignment-actions">
                    <button type="button" className="btn compact primary" onClick={() => decide(request, true)} disabled={pending}>{copy.approve}</button>
                    <button type="button" className="btn compact secondary" onClick={() => decide(request, false)} disabled={pending}>{copy.reject}</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {list.hasMore ? <LoadMoreButton messages={messages} onClick={list.more} fit={list.fit} shown={format.number(list.visible.length)} total={format.number(list.total)} controls="hold-requests-list" /> : null}
        </Card>
      ) : null}
      {toast.node}
    </>
  );
}
