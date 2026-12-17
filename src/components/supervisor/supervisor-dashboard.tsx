"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill, formatters } from "@/components/fleet/format";
import { faultTone, PRIORITY_TONE, STAGE_TONE, WORKSHOP_STATE_TONE } from "@/components/fleet/tones";
import { busyWorkshops, cardAlerts, daysPastDue, dashboardCards, supervisorMetrics, type CardAlert } from "@/features/maintenance/dashboard";
import { cardCode, EMPTY_FILTERS, filterCards, type CardSummary } from "@/features/maintenance/model";
import type { WorkshopSummary } from "@/features/workshops/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { HeaderLocaleSwitcher } from "@/components/i18n/header-locale-switcher";
import { HeaderInbox } from "@/components/layout/header-inbox";
import { faultTypeLabel } from "@/features/maintenance/fault-types";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";
import { LoadMoreButton, useLoadMore } from "@/components/layout/load-more";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  /** The supervisor's cards (their scope only); null when they could not be loaded. */
  cards: readonly CardSummary[] | null;
  /** Workshops with counts over the supervisor's cards; null when they could not be loaded. */
  workshops: readonly WorkshopSummary[] | null;
  generatedAt: string;
  /** Field work (trip, GPS, photos), kept below the maintenance overview. */
  /** Tasks assigned to the Supervisor from the branch page (إسناد مهمة). */
  assignedPanel?: ReactNode;
}>;

/** First batch and each "Load more" (2026-12-16) of the cards table, the alerts and the workshops. */
const TABLE_PAGE = 6;
const ALERTS_PAGE = 5;
const WORKSHOPS_PAGE = 3;
const AUTO_REFRESH_MS = 120_000;
const CLOCK_TICK_MS = 30_000;

function Dots() {
  return <span className="dots" aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</span>;
}

const ALERT_TONE: Record<CardAlert["kind"], string> = {
  past_due: "tone-danger",
  on_hold: "tone-warning",
  follow_up: "tone-warning",
  not_started: "tone-info",
};

/** Maintenance Supervisor dashboard (design: prime-branch-design/Maintenance Officer, #dashboard). Every figure comes from the supervisor's own data. */
export function SupervisorDashboard({ locale, messages, cards, workshops, generatedAt, assignedPanel }: Props) {
  const copy = messages.supervisor.dashboard;
  const fleet = messages.fleet;
  const router = useRouter();
  const format = formatters(locale);
  const rtl = locale === "ar" || locale === "ur";
  const now = Date.parse(generatedAt);
  const [query, setQuery] = useState("");
  const [tick, setTick] = useState(now);
  const clock = Math.max(tick, now);
  const [refreshing, startRefresh] = useTransition();
  const searchInput = useRef<HTMLInputElement>(null);

  // Relative "last updated" label, and a quiet refresh while the page is visible.
  useEffect(() => {
    const timer = window.setInterval(() => setTick(Date.now()), CLOCK_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  useSafeRefresh(AUTO_REFRESH_MS, { run: startRefresh });

  const metrics = useMemo(() => (cards ? supervisorMetrics(cards, now) : null), [cards, now]);
  const openCards = useMemo(() => (cards ? dashboardCards(cards, now) : []), [cards, now]);
  const rows = useMemo(() => filterCards(openCards, { ...EMPTY_FILTERS, query }), [openCards, query]);
  const alerts = useMemo(() => (cards ? cardAlerts(cards, now) : []), [cards, now]);
  const busy = useMemo(() => (workshops ? busyWorkshops(workshops) : []), [workshops]);
  // A new search starts the table again from its first batch.
  const tablePage = useLoadMore(rows, TABLE_PAGE, query);
  const alertsPage = useLoadMore(alerts, ALERTS_PAGE);
  const workshopsPage = useLoadMore(busy, WORKSHOPS_PAGE);
  const visibleRows = tablePage.visible;
  const visibleAlerts = alertsPage.visible;
  const arrow = rtl ? "←" : "→";
  const n = (value: number) => format.number(value);
  const loadError = <div className="empty-state centered" role="status"><strong>{fleet.common.loadError}</strong></div>;

  const metricList: { key: string; label: string; value: ReactNode; note: ReactNode; danger?: boolean }[] = metrics ? [
    { key: "total", label: copy.metrics.total, value: n(metrics.total), note: <><span><b>{n(metrics.open)}</b> {copy.metrics.totalNote}</span><span><b>{n(metrics.pastDue)}</b> {copy.metrics.pastDue}</span></> },
    { key: "progress", label: copy.metrics.inProgress, value: n(metrics.inProgress), note: <span><b>{n(metrics.pending)}</b> {copy.metrics.pending}</span> },
    { key: "hold", label: copy.metrics.onHold, value: n(metrics.onHold), note: <span>{copy.metrics.onHoldNote}</span>, danger: metrics.onHold > 0 },
    { key: "testing", label: copy.metrics.testing, value: n(metrics.testing), note: <span>{copy.metrics.testingNote}</span> },
    { key: "closed", label: copy.metrics.closed, value: n(metrics.closed), note: <span><b>{n(metrics.returning)}</b> {copy.metrics.closedNote}</span> },
    {
      key: "cost", label: copy.metrics.averageCost, note: <span>{copy.metrics.averageCostNote}</span>,
      value: metrics.averageClosedCost === null ? <span aria-label={messages.common.unavailable}>—</span> : format.money(metrics.averageClosedCost),
    },
  ] : [];

  const refreshLabel = refreshing ? copy.refreshing : fill(copy.updated, { time: format.ago(generatedAt, clock) });
  const filters = (
    <div className="intro-filter-controls">
      <button type="button" className="intro-last-updated followup-refresh" onClick={() => startRefresh(() => router.refresh())} disabled={refreshing} title={copy.refresh} aria-label={`${copy.refresh} · ${refreshLabel}`}>
        <svg viewBox="0 0 24 24" aria-hidden="true" className={refreshing ? "is-spinning" : undefined}><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.6 9a7 7 0 0 1 11.6-2L20 12M4 12l2.8 5a7 7 0 0 0 11.6-2" /></svg>
        <span aria-live="polite">{refreshLabel}</span>
      </button>
    </div>
  );

  const search = (
    <div className="intro-search">
      <div className="global-search-wrap">
        <label className="intro-search-box">
          <span className="sr-only">{copy.searchLabel}</span>
          <input
            ref={searchInput}
            type="search"
            autoComplete="off"
            placeholder={copy.searchPlaceholder}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === "Escape") setQuery(""); }}
            aria-controls="supervisor-cards"
          />
          <button
            type="button"
            aria-label={query ? copy.clearSearch : copy.search}
            title={query ? copy.clearSearch : copy.search}
            onClick={() => { if (query) setQuery(""); searchInput.current?.focus(); }}
          >
            {query
              ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
              : <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>}
          </button>
        </label>
      </div>
      <div className="intro-icon-group">
        <HeaderInbox messages={messages} fallbackHref="/notifications" />
        <HeaderLocaleSwitcher label={messages.common.languageLabel} locale={locale} />
      </div>
    </div>
  );

  function alertBody(alert: CardAlert): string {
    const values = { code: cardCode(alert.card.number), plate: alert.card.plate };
    switch (alert.kind) {
      case "past_due": return fill(copy.alerts.bodies.past_due, { ...values, days: n(daysPastDue(alert.card, now)) });
      case "on_hold": return fill(copy.alerts.bodies.on_hold, { ...values, reason: alert.card.holdNote || (alert.card.holdReason ? fleet.holdReasons[alert.card.holdReason] : fleet.stages.on_hold) });
      default: return fill(copy.alerts.bodies[alert.kind], values);
    }
  }

  const columns = copy.table.columns;
  const faultHeader = `${columns.faultType} · ${columns.workshop}`;
  const statusHeader = `${columns.status} · ${columns.priority}`;
  const dueHeader = `${columns.due} · ${columns.updated}`;

  return (
    <>
      <DashboardHeader title={copy.title} description={copy.description} messages={messages} filters={filters} search={search} />

      {metrics ? (
        <section className="metrics" aria-label={copy.metricsLabel} aria-busy={refreshing}>
          {metricList.map((metric) => (
            <Link key={metric.key} className={`metric metric-link${metric.danger ? " metric-danger" : ""}`} href="/maintenance-cards">
              <div className="metric-head"><span>{metric.label}</span><Dots /></div>
              <div className="metric-bottom">
                <div className="metric-note">{metric.note}</div>
                <strong className="metric-value">{metric.value}</strong>
              </div>
            </Link>
          ))}
        </section>
      ) : null}

      {/* Two equal columns in both rows, so the four panels line up (user request 2026-12-13). */}
      <section className={`content-grid${assignedPanel ? " supervisor-split" : ""}`}>
        <article className={`panel dashboard-capped${assignedPanel ? "" : " span-all"}`} id="supervisor-cards" aria-busy={refreshing}>
          <div className="panel-head">
            <div className="panel-title">
              <h2>{copy.table.title}</h2>
              <p>{copy.table.description}{openCards.length ? ` · ${fill(copy.table.shown, { count: n(rows.length) })}` : ""}</p>
            </div>
            <Link className="text-link" href="/maintenance-cards">{copy.table.viewAll} <span aria-hidden="true">{arrow}</span></Link>
          </div>
          {cards === null ? loadError : openCards.length === 0 ? (
            <div className="empty-state centered" role="status"><strong>{copy.table.empty}</strong></div>
          ) : rows.length === 0 ? (
            <div className="empty-state centered" role="status">
              <strong>{copy.table.noMatches}</strong>
              <button type="button" className="btn secondary" onClick={() => setQuery("")}>{copy.table.clearSearch}</button>
            </div>
          ) : (
            <>
              <div className="table-scroll table-cards">
                {/* Fits its half of the dashboard without scrolling (user request 2026-12-13): related columns share a cell. */}
                <table className="supervisor-cards-table">
                  <thead>
                    <tr>
                      <th scope="col">{copy.table.columns.card}</th>
                      <th scope="col">{copy.table.columns.vehicle}</th>
                      <th scope="col">{faultHeader}</th>
                      <th scope="col">{statusHeader}</th>
                      <th scope="col">{dueHeader}</th>
                      <th scope="col" className="num">{copy.table.columns.cost}</th>
                    </tr>
                  </thead>
                  <tbody id="supervisor-cards-body">
                    {visibleRows.map((card) => {
                      const href = `/maintenance-cards/${card.id}`;
                      const lateDays = daysPastDue(card, now);
                      const code = cardCode(card.number);
                      return (
                        <tr key={card.id} className={`is-clickable${lateDays ? " is-late" : ""}`} onClick={() => router.push(href)}>
                          <td className="vehicle-name">
                            <div className="supervisor-card-cell">
                              <span className="cell-primary">
                                <Link href={href} onClick={(event) => event.stopPropagation()} aria-label={fill(copy.table.openCard, { code })}><strong>{code}</strong></Link>
                                <small>{format.date(card.openedAt)}</small>
                              </span>
                              {lateDays ? <span className="status xs tone-danger">{fill(copy.table.lateDays, { days: n(lateDays) })}</span> : null}
                            </div>
                          </td>
                          <td data-label={copy.table.columns.vehicle}>
                            <span className="cell-primary"><strong>{card.plate}</strong><small>{card.branchName}</small></span>
                          </td>
                          <td data-label={faultHeader}>
                            <span className="supervisor-cell-stack">
                              <span className={`status xs no-dot ${faultTone(card.faultType)}`}>{faultTypeLabel(card.faultType, card.faultTypeNames, locale, fleet.faultTypes)}</span>
                              <small>{card.centerName ?? "—"}</small>
                            </span>
                          </td>
                          <td data-label={statusHeader}>
                            <span className="supervisor-cell-stack">
                              <span className={`status sm ${STAGE_TONE[card.stage]}`}>{fleet.stages[card.stage]}</span>
                              <span className={`status xs ${PRIORITY_TONE[card.priority]}`}>{fleet.priorities[card.priority]}</span>
                            </span>
                          </td>
                          <td data-label={dueHeader}>
                            <span className="cell-primary">
                              <strong className={lateDays ? "cell-overdue" : undefined}>{format.date(card.dueAt)}</strong>
                              <small>{format.ago(card.updatedAt, clock)}</small>
                            </span>
                          </td>
                          <td className="num" data-label={copy.table.columns.cost}>{format.money(card.estimatedCost)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {tablePage.hasMore ? <LoadMoreButton messages={messages} onClick={tablePage.more} fit={tablePage.fit} shown={n(visibleRows.length)} total={n(rows.length)} controls="supervisor-cards-body" /> : null}
            </>
          )}
        </article>
        {assignedPanel}
      </section>

      <section className="content-grid supervisor-split">
        <article className="panel dashboard-capped" id="supervisor-alerts">
          <div className="panel-head">
            <div className="panel-title">
              <h2>{copy.alerts.title}</h2>
              <p>{copy.alerts.description}</p>
            </div>
          </div>
          {cards === null ? loadError : alerts.length === 0 ? (
            <div className="empty-state centered" role="status"><strong>{copy.alerts.empty}</strong></div>
          ) : (
            <ul className="supervisor-alerts" id="supervisor-alert-list">
              {visibleAlerts.map((alert) => (
                <li key={alert.card.id}>
                  <Link className="supervisor-alert" href={`/maintenance-cards/${alert.card.id}`}>
                    <span className="supervisor-alert-head">
                      <strong>{copy.alerts.kinds[alert.kind].title}</strong>
                      <span className={`status xs ${ALERT_TONE[alert.kind]}`}>{copy.alerts.kinds[alert.kind].badge}</span>
                    </span>
                    <span className="supervisor-alert-body">{alertBody(alert)}</span>
                    <time dateTime={alert.since}>{format.ago(alert.since, clock)}</time>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {cards !== null && alertsPage.hasMore ? <LoadMoreButton messages={messages} onClick={alertsPage.more} fit={alertsPage.fit} shown={n(visibleAlerts.length)} total={n(alerts.length)} controls="supervisor-alert-list" /> : null}
        </article>

        <article className="panel dashboard-capped" id="supervisor-workshops">
          <div className="panel-head">
            <div className="panel-title">
              <h2>{copy.workshops.title}</h2>
              <p>{copy.workshops.description}</p>
            </div>
            <Link className="text-link" href="/workshops">{copy.workshops.manage} <span aria-hidden="true">{arrow}</span></Link>
          </div>
          {workshops === null ? loadError : busy.length === 0 ? (
            <div className="empty-state centered" role="status"><strong>{copy.workshops.empty}</strong></div>
          ) : (
            <ul className="supervisor-workshops" id="supervisor-workshop-list">
              {workshopsPage.visible.map((workshop) => (
                <li key={workshop.id}>
                  <Link className="supervisor-workshop" href={`/workshops/${workshop.id}`} aria-label={fill(copy.workshops.openWorkshop, { name: workshop.name })}>
                    <span className="supervisor-workshop-head">
                      <span>
                        <strong>{workshop.name}</strong>
                        <small>{[fleet.workshopKinds[workshop.kind], workshop.branchName].filter(Boolean).join(" · ")}</small>
                      </span>
                      <span className={`status xs ${WORKSHOP_STATE_TONE[workshop.state]}`}>{fleet.workshops.states[workshop.state]}</span>
                    </span>
                    <span className="supervisor-workshop-stats">
                      <span><small>{fleet.workshops.openCards}</small><b>{n(workshop.openCards)}</b></span>
                      <span><small>{fleet.workshops.vehiclesAtWorkshop}</small><b>{n(workshop.vehiclesAtWorkshop)}</b></span>
                      <span className={workshop.pastDueCards ? "is-late" : undefined}><small>{copy.workshops.late}</small><b>{n(workshop.pastDueCards)}</b></span>
                    </span>
                    <span className="supervisor-workshop-foot" aria-hidden="true">{copy.workshops.details} {arrow}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {workshops !== null && workshopsPage.hasMore ? <LoadMoreButton messages={messages} onClick={workshopsPage.more} fit={workshopsPage.fit} shown={n(workshopsPage.visible.length)} total={n(busy.length)} controls="supervisor-workshop-list" /> : null}
        </article>
      </section>
    </>
  );
}
