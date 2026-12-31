"use client";

import { readOrKept } from "@/features/offline/client/reads";
import Link from "next/link";
import { fill, formatters } from "@/components/fleet/format";
import { LoadMoreButton, usePagedList } from "@/components/layout/load-more";
import { cardCode } from "@/features/maintenance/model";
import { loadActivityEvents } from "@/features/monitor/actions";
import type { DashboardEvent, DashboardPeriod } from "@/features/monitor/dashboard";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

export type ActivityFeedFilter = Readonly<{ branchId: string; period: DashboardPeriod }>;

const NO_EVENTS: readonly DashboardEvent[] = [];

const filterKey = (filter: ActivityFeedFilter) => `${filter.branchId}|${filter.period}`;

function fetchActivity(after: DashboardEvent | null, key: string) {
  const [branchId, period] = key.split("|");
  return readOrKept(`activity:${key}:${after?.id ?? ""}`, () => loadActivityEvents({ branchId, period: Number(period) }, after ? { createdAt: after.createdAt, id: after.id } : null));
}

/**
 * "Latest activity" card events (Admin and Follow-up dashboards), read from the server page by
 * page (2026-12-17): the server renders the first page for `initialFilter`; "Load more" reads the
 * next one after the last event; a filter chosen on the page reads its own first page. Pages
 * already read are kept for the tab (`usePagedList` cache) while the newest events are unchanged.
 */
export function ActivityFeed({ locale, messages, id, initial, initialFilter, filter, now, cardLinks = false, emptyText }: Readonly<{
  locale: Locale;
  messages: Messages;
  id: string;
  /** The server's first page; null when it could not be read (the card then reads it itself). */
  initial: Readonly<{ items: readonly DashboardEvent[]; hasMore: boolean; total?: number | null }> | null;
  initialFilter: ActivityFeedFilter;
  /** The filter shown now; defaults to `initialFilter`. */
  filter?: ActivityFeedFilter;
  /** For relative times. */
  now: number;
  /** Link each card code to the read-only card page (Follow-up). */
  cardLinks?: boolean;
  emptyText: string;
}>) {
  const tx = useContentText();
  const fleet = messages.fleet;
  const format = formatters(locale);
  const list = usePagedList({
    initial: initial?.items ?? NO_EVENTS,
    initialHasMore: initial?.hasMore ?? false,
    initialTotal: initial?.total ?? null,
    fetchPage: fetchActivity,
    initialKey: initial ? filterKey(initialFilter) : "unread",
    filterKey: filterKey(filter ?? initialFilter),
    cacheKey: "card-events",
  });

  if (list.loading) {
    return (
      <div className="empty-state centered admin-dashboard-activity-empty" role="status" aria-busy="true">
        {list.failed && !list.pending ? (
          <>
            <strong role="alert">{messages.loadMore.failed}</strong>
            <button type="button" className="btn secondary compact" onClick={list.more}>{messages.loadMore.label}</button>
          </>
        ) : (
          <><span className="load-more-spinner" aria-hidden="true" /><strong>{messages.loadMore.loading}</strong></>
        )}
      </div>
    );
  }
  if (list.items.length === 0) {
    return <div className="empty-state centered admin-dashboard-activity-empty" role="status"><strong>{emptyText}</strong></div>;
  }
  return (
    <>
      <div className="timeline" id={id}>
        {list.items.map((event) => {
          const code = cardCode(event.cardNumber);
          const text = event.kind === "stage_changed" && event.fromStage && event.toStage
            ? fill(fleet.detail.events.stage_changed, { from: fleet.stages[event.fromStage], to: fleet.stages[event.toStage] })
            : fleet.detail.events[event.kind as keyof typeof fleet.detail.events] ?? event.kind;
          return (
            <div className="event" key={event.id}>
              <div>
                <strong>
                  {cardLinks ? <Link href={`/cards/${event.cardId}`} aria-label={fill(messages.monitor.dashboard.activity.openCard, { code })}>{code}</Link> : code}
                  {" · "}{event.plate} — {text}
                </strong>
                <small>{event.actor} · {tx(event.branchName)} · {format.dateTime(event.createdAt)}</small>
              </div>
              <span className="event-time">{format.ago(event.createdAt, now)}</span>
            </div>
          );
        })}
      </div>
      {list.hasMore || list.failed ? (
        <LoadMoreButton messages={messages} onClick={list.more} fit={list.fit} pending={list.pending} failed={list.failed} controls={id}
          shown={list.total !== null ? format.number(list.items.length) : undefined} total={list.total !== null ? format.number(list.total) : undefined} />
      ) : null}
    </>
  );
}
