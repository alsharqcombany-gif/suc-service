"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill, formatters } from "@/components/fleet/format";
import { faultTone, STAGE_TONE } from "@/components/fleet/tones";
import { useToast } from "@/components/fleet/toast";
import { cardCode } from "@/features/maintenance/model";
import {
  DASHBOARD_PERIODS,
  DEFAULT_PERIOD,
  dashboardMetrics,
  findSearchTarget,
  followUpRows,
  recentEvents,
  searchRows,
  type DashboardPeriod,
  type FollowUpRow,
} from "@/features/monitor/dashboard";
import type { DelayQueue, FollowupDashboardData } from "@/features/monitor/server";
import { DelayList, ExtensionDecisions } from "@/components/delays/delay-list";
import { ActivityTabsPanel } from "@/components/dashboard/activity-tabs";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { HeaderLocaleSwitcher } from "@/components/i18n/header-locale-switcher";
import { HeaderInbox } from "@/components/layout/header-inbox";
import { faultTypeLabel } from "@/features/maintenance/fault-types";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";

/** Unread operational notifications of the viewer (all branches); null when they could not be loaded. */
export type FeedSummary = Readonly<{ unread: number; urgent: number; stalled: number }>;

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  data: FollowupDashboardData;
  /** Delays that reached Follow-up (level 2+) and pending extension requests ("Support requests"); null when they could not be loaded. */
  queue: DelayQueue | null;
  /** Who reads the dashboard, for extension decisions (the server checks each decision again). */
  decisions: Readonly<{ viewerId: string; canDecide: boolean }>;
  feed: FeedSummary | null;
  initialBranch: string;
  initialPeriod: DashboardPeriod;
  /** Links the viewer may open; omitted when their permissions do not allow the page. */
  links: Readonly<{ vehicles?: string; cards?: string; notifications?: string; centers?: string }>;
}>;

const TABLE_PREVIEW = 8;
const ACTIVITY_PREVIEW = 6;
const AUTO_REFRESH_MS = 120_000;
const CLOCK_TICK_MS = 30_000;

function Dots() {
  return <span className="dots" aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</span>;
}

type Metric = Readonly<{ key: string; label: string; value: ReactNode; notes: [string, string][]; href?: string; title?: string }>;

/** Follow-up dashboard (design: prime-branch-design/new dash, #dashboard-view). Every figure comes from `data`; no costs are received. */
export function FollowupDashboard({ locale, messages, data, queue, decisions, feed, initialBranch, initialPeriod, links }: Props) {
  const copy = messages.monitor.dashboard;
  const fleet = messages.fleet;
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const generatedAt = Date.parse(data.generatedAt);
  const [branchId, setBranchId] = useState(data.branches.some((branch) => branch.id === initialBranch) ? initialBranch : "");
  const [period, setPeriod] = useState<DashboardPeriod>(initialPeriod);
  const [query, setQuery] = useState("");
  const [tableExpanded, setTableExpanded] = useState(false);
  const [activityExpanded, setActivityExpanded] = useState(false);
  const [queueExpanded, setQueueExpanded] = useState(false);
  const [tick, setTick] = useState(generatedAt);
  // Never earlier than the data itself (after a refresh the data is newer than the last tick).
  const clock = Math.max(tick, generatedAt);
  const [refreshing, startRefresh] = useTransition();
  const searchInput = useRef<HTMLInputElement>(null);

  // Relative "last updated" label, and a quiet refresh while the page is visible.
  useEffect(() => {
    const timer = window.setInterval(() => setTick(Date.now()), CLOCK_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  useSafeRefresh(AUTO_REFRESH_MS, { run: startRefresh });

  function updateUrl(nextBranch: string, nextPeriod: DashboardPeriod) {
    const url = new URL(window.location.href);
    if (nextBranch) url.searchParams.set("branch", nextBranch); else url.searchParams.delete("branch");
    if (nextPeriod !== 30) url.searchParams.set("period", String(nextPeriod)); else url.searchParams.delete("period");
    window.history.replaceState(null, "", url);
  }

  const branchName = useMemo(() => new Map(data.branches.map((branch) => [branch.id, branch.name])), [data.branches]);
  const scopedVehicles = useMemo(() => data.vehicles.filter((vehicle) => !branchId || vehicle.branchId === branchId), [data.vehicles, branchId]);
  const scopedCards = useMemo(() => data.cards.filter((card) => !branchId || card.branchId === branchId), [data.cards, branchId]);
  const metrics = useMemo(() => dashboardMetrics(data.vehicles, data.cards, data.centers, { branchId, period }, generatedAt), [data, branchId, period, generatedAt]);
  const allRows = useMemo(() => followUpRows(scopedVehicles, scopedCards, generatedAt), [scopedVehicles, scopedCards, generatedAt]);
  const rows = useMemo(() => searchRows(allRows, query), [allRows, query]);
  const events = useMemo(() => recentEvents(data.events, { branchId, period }, generatedAt), [data.events, branchId, period, generatedAt]);
  const visibleRows = tableExpanded || query ? rows : rows.slice(0, TABLE_PREVIEW);
  const visibleEvents = activityExpanded ? events : events.slice(0, ACTIVITY_PREVIEW);
  // The queue follows the branch filter (the period does not apply: delays are about now).
  const visibleQueue = useMemo(() => (queue?.delays ?? []).filter((item) => !branchId || item.branchId === branchId), [queue, branchId]);
  const visibleExtensions = useMemo(() => (queue?.extensions ?? []).filter((item) => !branchId || item.branchId === branchId), [queue, branchId]);
  const pendingExtensions = visibleExtensions.filter((request) => request.status === "pending").length;

  function runSearch() {
    const target = findSearchTarget(scopedVehicles, data.centers, query);
    if (!target) { toast.show(copy.notFound); return; }
    if (target.kind === "vehicle" && links.vehicles) router.push(`${links.vehicles}/${target.id}`);
    else if (target.kind === "center" && links.centers) router.push(`${links.centers}/${target.id}`);
    else toast.show(copy.notFound);
  }

  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") { event.preventDefault(); runSearch(); }
    if (event.key === "Escape") setQuery("");
  }

  const repairValue = metrics.averageRepairHours === null
    ? <span aria-label={copy.metrics.unavailable}>—</span>
    : metrics.averageRepairHours < 48
      ? <>{format.number(Math.round(metrics.averageRepairHours * 10) / 10)}<span className="metric-unit">{copy.metrics.hours}</span></>
      : <>{format.number(Math.round(metrics.averageRepairHours / 2.4) / 10)}<span className="metric-unit">{copy.metrics.days}</span></>;

  const n = (value: number) => format.number(value);
  const metricList: Metric[] = [
    { key: "vehicles", label: copy.metrics.vehicles, value: n(metrics.vehicles), href: links.vehicles, notes: [[n(metrics.branches), copy.metrics.branches], [n(metrics.atWorkshop), copy.metrics.atWorkshop]] },
    { key: "cards", label: copy.metrics.openCards, value: n(metrics.openCards), href: links.cards, notes: [[n(metrics.openedInPeriod), copy.metrics.openedInPeriod], [n(metrics.pastDue), copy.metrics.pastDue]] },
    {
      key: "alerts", label: copy.metrics.alerts, value: feed ? n(feed.unread) : "—", href: links.notifications, title: copy.metrics.alertsScope,
      notes: [[feed ? n(feed.urgent) : "—", copy.metrics.urgent], [feed ? n(feed.stalled) : "—", copy.metrics.stalled]],
    },
    { key: "followup", label: copy.metrics.followUpDue, value: n(metrics.followUpDue), href: links.cards, notes: [[n(metrics.onHold), copy.metrics.onHold], [n(metrics.waitingParts), copy.metrics.waitingParts]] },
    { key: "action", label: copy.metrics.needsAction, value: n(metrics.needsAction), href: "#followup-vehicles", notes: [[n(metrics.urgent), copy.metrics.urgentPriority], [n(metrics.high), copy.metrics.highPriority]] },
    { key: "repair", label: copy.metrics.repairTime, value: repairValue, href: links.centers, notes: [[n(metrics.closedInPeriod), copy.metrics.closed], [n(metrics.activeCenters), copy.metrics.centers]] },
  ];

  const periodLabel: Record<DashboardPeriod, string> = { 7: copy.last7, 30: copy.last30, 90: copy.last90 };

  const filters = (
    <div className="intro-filter-controls">
      {/* is-filtered: a non-default choice, marked by a dot where the filter is shown as an icon (phones). */}
      <label className={`intro-filter-select${branchId ? " is-filtered" : ""}`}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 21h18M5 21V7l7-4 7 4v14M9 10h1M14 10h1M9 14h1M14 14h1M10 21v-4h4v4" /></svg>
        <select aria-label={copy.branch} value={branchId} onChange={(event) => { const value = event.currentTarget.value; setBranchId(value); updateUrl(value, period); }}>
          <option value="">{copy.allBranches}</option>
          {data.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select>
      </label>
      <label className={`intro-filter-select${period !== DEFAULT_PERIOD ? " is-filtered" : ""}`}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></svg>
        <select aria-label={copy.period} value={period} onChange={(event) => { const value = Number(event.currentTarget.value) as DashboardPeriod; setPeriod(value); updateUrl(branchId, value); }}>
          {DASHBOARD_PERIODS.map((days) => <option key={days} value={days}>{periodLabel[days]}</option>)}
        </select>
      </label>
      <button type="button" className="intro-last-updated followup-refresh" onClick={() => startRefresh(() => router.refresh())} disabled={refreshing} title={copy.refresh} aria-label={`${copy.refresh} · ${fill(copy.updated, { time: format.ago(data.generatedAt, clock) })}`}>
        <svg viewBox="0 0 24 24" aria-hidden="true" className={refreshing ? "is-spinning" : undefined}><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.6 9a7 7 0 0 1 11.6-2L20 12M4 12l2.8 5a7 7 0 0 0 11.6-2" /></svg>
        <span aria-live="polite">{refreshing ? copy.refreshing : fill(copy.updated, { time: format.ago(data.generatedAt, clock) })}</span>
      </button>
    </div>
  );

  const search = (
    <div className="intro-search">
      <div className="global-search-wrap">
        <label className="intro-search-box">
          <span className="sr-only">{copy.searchLabel}</span>
          <input ref={searchInput} type="search" autoComplete="off" placeholder={copy.searchPlaceholder} value={query} onChange={(event) => setQuery(event.currentTarget.value)} onKeyDown={onSearchKey} aria-controls="followup-vehicles" />
          <button
            type="button"
            aria-label={query ? copy.clearSearch : copy.search}
            title={query ? copy.clearSearch : copy.search}
            onClick={() => { if (query.trim()) { setQuery(""); searchInput.current?.focus(); } else searchInput.current?.focus(); }}
          >
            {query
              ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
              : <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>}
          </button>
        </label>
      </div>
      <div className="intro-icon-group">
        <HeaderInbox messages={messages} fallbackHref={links.notifications} />
        <HeaderLocaleSwitcher label={messages.common.languageLabel} locale={locale} />
      </div>
    </div>
  );

  function statusBadge(row: FollowUpRow) {
    if (row.flagged) return <span className="status critical">{copy.table.flagged}</span>;
    if (row.late) return <span className="status sm tone-danger">{copy.table.late}</span>;
    if (row.stage) return <span className={`status sm ${STAGE_TONE[row.stage]}`}>{fleet.stages[row.stage]}</span>;
    return <span className="cell-muted">{copy.table.noCard}</span>;
  }

  return (
    <>
      <DashboardHeader title={copy.title} description={copy.description} messages={messages} filters={filters} search={search} />

      <section className="metrics" aria-label={copy.metricsLabel}>
        {metricList.map((metric) => {
          const body = (
            <>
              <div className="metric-head"><span>{metric.label}</span><Dots /></div>
              <div className="metric-bottom">
                <div className="metric-note">{metric.notes.map(([value, label]) => <span key={label}><b>{value}</b> {label}</span>)}</div>
                <strong className="metric-value">{metric.value}</strong>
              </div>
            </>
          );
          return metric.href
            ? <Link key={metric.key} className="metric metric-link" href={metric.href} title={metric.title}>{body}</Link>
            : <article key={metric.key} className="metric" title={metric.title}>{body}</article>;
        })}
      </section>

      <section className="content-grid">
        <article className="panel span-all" id="followup-vehicles" aria-busy={refreshing}>
          <div className="panel-head">
            <div className="panel-title">
              <h2>{copy.table.title}</h2>
              <p>{copy.table.description}{allRows.length ? ` · ${fill(copy.table.shown, { count: n(rows.length) })}` : ""}</p>
            </div>
            {links.vehicles ? <Link className="text-link" href={links.vehicles}>{copy.table.viewRegister} <span aria-hidden="true">{locale === "ar" || locale === "ur" ? "←" : "→"}</span></Link> : null}
          </div>
          {allRows.length === 0 ? (
            <div className="empty-state centered" role="status"><strong>{copy.table.empty}</strong></div>
          ) : rows.length === 0 ? (
            <div className="empty-state centered" role="status">
              <strong>{copy.table.noMatches}</strong>
              <button type="button" className="btn secondary" onClick={() => setQuery("")}>{copy.table.clearSearch}</button>
            </div>
          ) : (
            <>
              <div className="table-scroll table-cards">
                <table className="fleet-followup-table" style={{ ["--table-min-width" as string]: "1180px" }}>
                  <thead>
                    <tr>
                      <th scope="col">{copy.table.columns.vehicle}</th>
                      <th scope="col">{copy.table.columns.center}</th>
                      <th scope="col">{copy.table.columns.faultType}</th>
                      <th scope="col">{copy.table.columns.supervisor}</th>
                      <th scope="col">{copy.table.columns.status}</th>
                      <th scope="col" className="num">{copy.table.columns.cards}</th>
                      <th scope="col">{copy.table.columns.entry}</th>
                      <th scope="col">{copy.table.columns.due}</th>
                      <th scope="col">{copy.table.columns.updated}</th>
                      <th scope="col"><span className="sr-only">{copy.table.columns.open}</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map((row) => {
                      const href = links.vehicles ? `${links.vehicles}/${row.vehicleId}` : null;
                      return (
                        <tr
                          key={row.vehicleId}
                          className={[href && "is-clickable", row.flagged && "vehicle-needs-tracking is-alerting"].filter(Boolean).join(" ") || undefined}
                          onClick={href ? () => router.push(href) : undefined}
                        >
                          <td className="vehicle-name">
                            <span className="cell-primary">
                              {href
                                ? <Link href={href} onClick={(event) => event.stopPropagation()} aria-label={fill(copy.table.openVehicle, { plate: row.plate })}><strong>{row.plate}</strong></Link>
                                : <strong>{row.plate}</strong>}
                              <small>{[row.description, row.branchName].filter(Boolean).join(" · ")}</small>
                            </span>
                          </td>
                          <td data-label={copy.table.columns.center}>{row.centerName ?? "—"}</td>
                          <td data-label={copy.table.columns.faultType}>{row.faultType ? <span className={`status xs no-dot ${faultTone(row.faultType)}`}>{faultTypeLabel(row.faultType, row.faultTypeNames, locale, fleet.faultTypes)}</span> : "—"}</td>
                          <td data-label={copy.table.columns.supervisor}>{row.supervisorName ?? <span className="cell-muted">{messages.monitor.vehicles.unassigned}</span>}</td>
                          <td data-label={copy.table.columns.status}>{statusBadge(row)}</td>
                          <td className="num" data-label={copy.table.columns.cards}>{n(row.cardCount)}</td>
                          <td data-label={copy.table.columns.entry}>{format.date(row.workshopEntryAt)}</td>
                          <td className={row.late ? "cell-overdue" : undefined} data-label={copy.table.columns.due}>{format.date(row.dueAt)}</td>
                          <td className="cell-muted" data-label={copy.table.columns.updated}>{format.ago(row.lastActivityAt, clock)}</td>
                          <td className="chevron" aria-hidden="true">{locale === "ar" || locale === "ur" ? "‹" : "›"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {!query && rows.length > TABLE_PREVIEW ? (
                <div className="panel-foot followup-dashboard-more">
                  <button type="button" className="btn secondary compact" aria-expanded={tableExpanded} aria-controls="followup-vehicles" onClick={() => setTableExpanded((value) => !value)}>
                    {tableExpanded ? copy.table.showLess : fill(copy.table.showMore, { count: n(rows.length) })}
                  </button>
                </div>
              ) : null}
            </>
          )}
        </article>
      </section>

      <section className="content-grid">
        {/* Two tabs (user request 2026-12-15): Activities and Extension requests; the requests left the Support card. */}
        <ActivityTabsPanel
          id="followup-activity"
          title={copy.activity.title}
          description={<>{copy.activity.description}{branchId ? ` · ${branchName.get(branchId) ?? ""}` : ""} · {periodLabel[period]}</>}
          label={messages.adminDashboardActivity.tabsLabel}
          tabs={[
            {
              key: "activities",
              label: messages.adminDashboardActivity.activitiesTab,
              actions: events.length > ACTIVITY_PREVIEW ? (
                <button type="button" className="text-link" aria-expanded={activityExpanded} aria-controls="followup-activity-list" onClick={() => setActivityExpanded((value) => !value)}>
                  {activityExpanded ? copy.activity.showLess : copy.activity.showAll}
                </button>
              ) : null,
              content: events.length === 0 ? (
                <div className="empty-state centered" role="status"><strong>{copy.activity.empty}</strong></div>
              ) : (
                <div className="timeline" id="followup-activity-list">
                  {visibleEvents.map((event) => {
                    const code = cardCode(event.cardNumber);
                    const text = event.kind === "stage_changed" && event.fromStage && event.toStage
                      ? fill(fleet.detail.events.stage_changed, { from: fleet.stages[event.fromStage], to: fleet.stages[event.toStage] })
                      : fleet.detail.events[event.kind as keyof typeof fleet.detail.events] ?? event.kind;
                    return (
                      <div className="event" key={event.id}>
                        <div>
                          <strong>
                            {links.cards
                              ? <Link href={`/cards/${event.cardId}`} aria-label={fill(copy.activity.openCard, { code })}>{code}</Link>
                              : code}
                            {" · "}{event.plate} — {text}
                          </strong>
                          <small>{event.actor} · {event.branchName} · {format.dateTime(event.createdAt)}</small>
                        </div>
                        <span className="event-time">{format.ago(event.createdAt, clock)}</span>
                      </div>
                    );
                  })}
                </div>
              ),
            },
            {
              key: "extensions",
              label: messages.adminDashboardActivity.extensionsTab,
              count: pendingExtensions > 0 ? format.number(pendingExtensions) : undefined,
              content: visibleExtensions.length > 0 ? (
                <ExtensionDecisions
                  locale={locale}
                  messages={messages}
                  requests={visibleExtensions}
                  viewerId={decisions.viewerId}
                  canDecide={decisions.canDecide}
                  canOverride={false}
                  links={links.cards ? "followup" : "admin"}
                />
              ) : (
                <div className="empty-state centered admin-dashboard-activity-empty" role="status">
                  <strong>{queue === null ? copy.support.unavailable : messages.adminDashboardActivity.extensionsEmpty}</strong>
                </div>
              ),
            },
          ]}
        />

        <article className="panel admin-dashboard-activity-panel dashboard-capped" id="followup-support">
          <div className="panel-head">
            <div className="panel-title">
              <h2>{copy.support.title}</h2>
              <p>{copy.support.description}{branchId ? ` · ${branchName.get(branchId) ?? ""}` : ""}</p>
            </div>
            {visibleQueue.length > ACTIVITY_PREVIEW ? (
              <button type="button" className="text-link" aria-expanded={queueExpanded} aria-controls="followup-support-list" onClick={() => setQueueExpanded((value) => !value)}>
                {queueExpanded ? copy.activity.showLess : copy.activity.showAll}
              </button>
            ) : null}
          </div>
          {visibleQueue.length === 0 ? (
            <div className="empty-state centered admin-dashboard-activity-empty" role="status"><strong>{queue === null ? copy.support.unavailable : copy.support.empty}</strong></div>
          ) : (
            <>
              {visibleQueue.length > 0 ? (
                <DelayList
                  locale={locale}
                  messages={messages}
                  delays={queueExpanded ? visibleQueue : visibleQueue.slice(0, ACTIVITY_PREVIEW)}
                  now={clock}
                  links="followup"
                  id="followup-support-list"
                />
              ) : null}
            </>
          )}
        </article>
      </section>
      {toast.node}
    </>
  );
}
