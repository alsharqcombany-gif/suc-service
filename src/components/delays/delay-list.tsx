"use client";

import Link from "next/link";
import { LoadMoreButton, useLoadMore, usePagedList } from "@/components/layout/load-more";
import { useRouter } from "@/components/offline/router";
import { useCallback, useState, useTransition } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { decideCardExtension, type DelayActionResult } from "@/features/delays/actions";
import type { Delay, DelayPage, ExtensionRequest } from "@/features/delays/model";
import { loadMoreEscalations } from "@/features/monitor/actions";
import { cardCode } from "@/features/maintenance/model";
import { tripHref } from "@/components/admin/feed-item-href";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { ExtensionRow, LEVEL_TONE } from "./card-delay-panel";
import { useContentText } from "@/components/i18n/content-text";

/**
 * Whose dashboard (Admin or Follow-up): both open the exact record (user request 2026-12-17): a maintenance delay
 * its read-only card, a road incident the traveler's tracking page.
 */
export type DelayLinks = "admin" | "followup";

function delayHref(_links: DelayLinks, delay: Delay): string | null {
  if (delay.kind === "road") return delay.responsibleId ? tripHref(delay.responsibleId, null, false) : "/trips";
  return delay.cardId ? `/cards/${encodeURIComponent(delay.cardId)}` : null;
}

/** Open delays (dashboards): what, where, who is responsible, the recorded reason, and the level reached. */
export function DelayList({ locale, messages, delays, now, links, id, pageSize }: Readonly<{
  locale: Locale;
  messages: Messages;
  delays: readonly Delay[];
  now: number;
  links: DelayLinks;
  id?: string;
  /** Show this many, then "Load more" adds as many again (2026-12-16); omitted: all. */
  pageSize?: number;
}>) {
  const tx = useContentText();
  const copy = messages.delays;
  const format = formatters(locale);
  const page = useLoadMore(delays, pageSize ?? Number.POSITIVE_INFINITY);
  return (
    <>
    <ul className="admin-escalation-list" id={id}>
      {page.visible.map((delay) => {
        const code = delay.cardNumber !== null ? cardCode(delay.cardNumber) : null;
        const href = delayHref(links, delay);
        const body = (
          <>
            <strong>{code ? <><bdi>{code}</bdi> · </> : null}<bdi>{delay.plate ?? "—"}</bdi> — {copy.types[delay.type]}</strong>
            <small>
              {[tx(delay.branchName), delay.responsible ? fill(copy.panel.responsible, { name: delay.responsible }) : copy.panel.noResponsible].filter(Boolean).join(" · ")}
            </small>
            <small>{copy.panel.reason}: {tx(delay.reason) ?? copy.panel.noReason}{delay.paused ? ` · ${copy.dashboard.extensionAwaiting}` : ""}</small>
          </>
        );
        return (
          <li key={delay.id}>
            {href ? <Link href={href} aria-label={code ? fill(copy.dashboard.openCard, { code }) : undefined}>{body}</Link> : <div>{body}</div>}
            <span className={`status sm ${LEVEL_TONE[delay.level]}`} title={fill(copy.levelLabel, { level: format.number(delay.level), who: copy.levels[delay.level] })}>
              {fill(copy.dashboard.atLevel, { level: format.number(delay.level), time: format.ago(delay.levelAt, now) })}
            </span>
          </li>
        );
      })}
    </ul>
    {page.hasMore ? <LoadMoreButton messages={messages} onClick={page.more} fit={page.fit} shown={format.number(page.visible.length)} total={format.number(page.total)} controls={id} /> : null}
    </>
  );
}

/**
 * The Admin dashboard's escalations (level 3), read from the server page by page (2026-12-17):
 * the first page comes with the dashboard (with the total, for "5 of 18"); "Load more" reads the
 * next page after the last one shown, in the same branch filter. A refresh after any change
 * brings a new first page and the list starts again from it.
 */
export function EscalationsList({ locale, messages, initial, branchId, now, id }: Readonly<{
  locale: Locale;
  messages: Messages;
  initial: DelayPage;
  branchId: string;
  now: number;
  id: string;
}>) {
  const format = formatters(locale);
  const fetchPage = useCallback(
    (after: Delay | null) => (after ? loadMoreEscalations(branchId, { levelAt: after.levelAt, id: after.id }) : Promise.resolve({ ok: false } as const)),
    [branchId],
  );
  const list = usePagedList({ initial: initial.items, initialHasMore: initial.hasMore, fetchPage });
  const total = initial.total === null ? undefined : format.number(Math.max(initial.total, list.items.length));
  return (
    <>
      <DelayList locale={locale} messages={messages} delays={list.items} now={now} links="admin" id={id} />
      {list.hasMore || list.failed ? (
        <LoadMoreButton messages={messages} onClick={list.more} fit={list.fit} pending={list.pending} failed={list.failed} shown={total ? format.number(list.items.length) : undefined} total={total} controls={id} />
      ) : null}
    </>
  );
}

/**
 * Extension requests on a dashboard: approve or reject pending ones
 * (`canDecide`: Follow-up, Admin; never one's own), and reverse the latest
 * decision on a card (`canOverride`: Admin).
 */
export function ExtensionDecisions({ locale, messages, requests, viewerId, canDecide, canOverride, pageSize, id }: Readonly<{
  locale: Locale;
  messages: Messages;
  requests: readonly ExtensionRequest[];
  viewerId: string;
  canDecide: boolean;
  canOverride: boolean;
  links: DelayLinks;
  /** Show this many, then "Load more" adds as many again (2026-12-16); omitted: all. */
  pageSize?: number;
  id?: string;
}>) {
  const copy = messages.delays;
  const router = useRouter();
  const page = useLoadMore(requests, pageSize ?? Number.POSITIVE_INFINITY);
  const format = formatters(locale);
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<Readonly<{ tone: "success" | "danger"; text: string }> | null>(null);
  // Only a card's latest request can be reversed; the list is newest first per status, so compare creation times.
  const latestByCard = new Map<string, ExtensionRequest>();
  for (const request of requests) {
    const current = latestByCard.get(request.cardId);
    if (!current || Date.parse(request.createdAt) > Date.parse(current.createdAt)) latestByCard.set(request.cardId, request);
  }

  function decide(request: ExtensionRequest, approve: boolean, note: string, override: boolean) {
    setFeedback(null);
    startTransition(async () => {
      const result = await decideCardExtension(request.id, approve, note, override).catch((): DelayActionResult => ({ ok: false, error: "failed" }));
      setFeedback(result.ok ? { tone: "success", text: copy.extension.decided } : { tone: "danger", text: copy.errors[result.error] });
      if (result.ok) router.refresh();
    });
  }

  return (
    <>
      {feedback ? <p className={`request-update-status tone-${feedback.tone}`} role={feedback.tone === "danger" ? "alert" : "status"}>{feedback.text}</p> : null}
      <ul className="admin-escalation-list" id={id}>
        {page.visible.map((request) => (
          <ExtensionRow
            key={request.id}
            locale={locale}
            messages={messages}
            request={request}
            pending={pending}
            href={`/cards/${encodeURIComponent(request.cardId)}`}
            canDecide={canDecide && request.status === "pending" && request.requestedById !== viewerId}
            canReverse={canOverride && request.status !== "pending" && latestByCard.get(request.cardId)?.id === request.id}
            onDecide={(approve, note, override) => decide(request, approve, note, override)}
          />
        ))}
      </ul>
      {page.hasMore ? <LoadMoreButton messages={messages} onClick={page.more} fit={page.fit} shown={format.number(page.visible.length)} total={format.number(page.total)} controls={id} /> : null}
    </>
  );
}
