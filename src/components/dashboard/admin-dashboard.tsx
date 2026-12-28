import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill } from "@/components/fleet/format";
import { AdminDashboardFilters } from "@/components/dashboard/admin-dashboard-filters";
import { AdminDashboardReports } from "@/components/dashboard/admin-dashboard-reports";
import { AccountSwitch } from "@/components/view-as/account-switch";
import type { ViewAsOptions } from "@/features/view-as/server";
import type { FeedSummary } from "@/components/followup/followup-dashboard";
import type { AdminDashboardData } from "@/features/monitor/server";
import { DEFAULT_PERIOD } from "@/features/monitor/dashboard";
import type { HoldRequest } from "@/features/work/holds";
import type { Locale } from "@/i18n/config";
import type { AdminDashboardMetricId, Messages } from "@/i18n/types";

type AdminDashboardProps = Readonly<{
  locale: Locale;
  messages: Messages;
  /** Live fleet, maintenance, and money figures; null when they could not be loaded. */
  data: AdminDashboardData | null;
  /** Unread operational notifications; null when unavailable. */
  feed: FeedSummary | null;
  notificationsHref?: string;
  notificationCount?: number;
  /** "Switch account" choices: omitted without `accounts:view-as`; null when they could not be loaded. */
  viewAs?: ViewAsOptions | null;
  /** Workers' requests to pause their task for an urgent one: a tab of the activity card. */
  holdRequests?: HoldRequest[] | null;
}>;

/**
 * A figure on a summary card. `value: null` shows a dash (no data). A detail
 * that is `undefined` shows only its label; `null` shows a dash.
 */
type Figure = Readonly<{ value: string | null; details: readonly [string | null | undefined, string | null | undefined]; change?: Change | null }>;

/**
 * A change arrow (like a market ticker): the difference against the start of
 * the selected period. `rising` says whether a rise is good (green), bad
 * (red), or neither (neutral); a fall gets the opposite tone.
 */
type Change = Readonly<{ delta: number; text: string; rising: "good" | "bad" | "neutral" }>;

const MONEY_METRICS: readonly AdminDashboardMetricId[] = ["totalCost", "paid", "vaultBalance", "fundingGap"];

function figures(locale: Locale, data: AdminDashboardData | null, feed: FeedSummary | null): Record<AdminDashboardMetricId, Figure> {
  const count = new Intl.NumberFormat(locale);
  const money = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const percent = (value: number | null) => (value === null ? null : new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(value / 100));
  const n = (value: number | null | undefined) => (value === null || value === undefined ? null : count.format(value));
  const sar = (value: number | null | undefined) => (value === null || value === undefined ? null : money.format(value));
  const s = data?.summary;
  const f = data?.financial;
  const change = (now: number | null | undefined, before: number | null | undefined, format: Intl.NumberFormat, rising: Change["rising"]): Change | null => {
    if (now == null || before == null) return null;
    const delta = Math.round((now - before) * 100) / 100;
    return { delta, text: format.format(Math.abs(delta)), rising };
  };
  return {
    vehicles: { value: n(s?.vehicles.total), details: [n(s?.vehicles.branches), n(s?.vehicles.atWorkshop)] },
    openCards: { value: n(s?.cards.open), details: [n(s?.cards.total), n(s?.cards.pastDue)], change: change(s?.cards.open, s?.cards.openAtStart, count, "bad") },
    alerts: { value: n(feed?.unread), details: [n(feed?.stalled), n(feed?.urgent)] },
    waitingWorkshop: { value: n(s?.waitingWorkshop.count), details: [n(s?.waitingWorkshop.pastDue), n(s?.waitingWorkshop.onHold)] },
    needsAction: { value: n(s?.needsAction.count), details: [n(s?.needsAction.urgent), n(s?.needsAction.high)] },
    branches: { value: n(s?.branches.active), details: [n(s?.branches.covered), undefined] },
    atWorkshop: { value: n(s?.atWorkshop.count), details: [percent(s?.atWorkshop.fleetPercent ?? null), undefined] },
    lateVehicles: { value: n(s?.lateVehicles.count), details: [n(s?.lateVehicles.needsFollowUp), undefined] },
    totalCost: { value: sar(f?.estimatedCostSar), details: [n(f?.branches), n(f?.vehicles)] },
    // Paid is only Vault expenses recorded against cards; the Vault balance is the ledger's (user rules 2026-12-13).
    paid: {
      value: f ? sar(f.paidToDateSar) : null, details: [percent(f?.paidPercent ?? null), sar(f?.outstandingSar)],
      change: f && f.paidInPeriodSar !== null ? change(f.paidToDateSar, f.paidToDateSar - f.paidInPeriodSar, money, "neutral") : null,
    },
    vaultBalance: {
      value: sar(f?.vault?.balanceSar), details: [sar(f?.vault?.depositsSar), sar(f?.vault?.outflowsSar)],
      change: change(f?.vault?.balanceSar, f?.vault?.balanceAtStartSar, money, "good"),
    },
    fundingGap: { value: sar(f?.fundingGapSar), details: [sar(f?.outstandingSar), sar(f?.vault?.balanceSar)] },
  };
}

/**
 * The Admin dashboard. Follow-up and Maintenance Supervisor have their own
 * dashboards; Worker and Driver share `FieldDashboard`.
 */
export function AdminDashboard({ locale, messages, data, feed, notificationsHref, notificationCount, viewAs, holdRequests }: AdminDashboardProps) {
  const copy = messages.roleDashboards.admin;
  const reports = messages.adminDashboardReports;
  const values = figures(locale, data, feed);
  const since = data ? fill(reports.metricChangeSince, { days: new Intl.NumberFormat(locale).format(data.filter.period) }) : "";
  const changeChip = (change: Change | null | undefined) => {
    if (!change) return null;
    const direction = change.delta > 0 ? "up" : change.delta < 0 ? "down" : "flat";
    const good = change.rising === "neutral" || direction === "flat" ? null : (direction === "up") === (change.rising === "good");
    const tone = good === null ? "is-neutral" : good ? "is-good" : "is-bad";
    const label = direction === "flat" ? reports.metricChangeFlat : fill(direction === "up" ? reports.metricChangeUp : reports.metricChangeDown, { change: change.text });
    return (
      <span className={`metric-change ${tone}`} title={`${label} · ${since}`}>
        <span aria-hidden="true">{direction === "up" ? "▲" : direction === "down" ? "▼" : "▬"}</span>
        <span className="sr-only">{label} · {since}</span>
        <bdi aria-hidden="true">{direction === "flat" ? "0" : change.text}</bdi>
      </span>
    );
  };
  const operational = messages.adminDashboardMetrics.filter((metric) => !MONEY_METRICS.includes(metric.id));
  // Money cards are shown only to viewers allowed to see money (the server sends none otherwise), in their own row.
  const money = data === null || data.financial !== null ? messages.adminDashboardMetrics.filter((metric) => MONEY_METRICS.includes(metric.id)) : [];
  const card = (metric: (typeof operational)[number]) => {
    const figure = values[metric.id];
    return (
      <article className="metric" key={metric.id}>
        <div className="metric-head">
          <span>{metric.label}</span>
          <span className="dots" aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</span>
        </div>
        <div className="metric-bottom">
          <span className="metric-note">
            {metric.details.map((detail, index) => {
              const value = figure.details[index];
              return <span key={detail}>{value === undefined ? null : <b>{value ?? "—"}</b>}{detail}</span>;
            })}
          </span>
          <span className="metric-figure">
            <strong className="metric-value">
              {figure.value ?? "—"}{metric.unit && <span className="metric-unit">{metric.unit}</span>}
            </strong>
            {figure.value === null ? null : changeChip(figure.change)}
          </span>
        </div>
      </article>
    );
  };

  return (
    <>
      <DashboardHeader
        title={messages.navigation.roles.admin}
        description={copy.description}
        messages={messages}
        showControls
        filters={(
          <div className="intro-account-switch-wrap">
            {/* Without data there is nothing to filter: the filters are omitted rather than shown inert. */}
            {data ? <AdminDashboardFilters locale={locale} messages={messages} branches={data.branches} filter={data.filter} generatedAt={data.generatedAt} /> : null}
            {viewAs !== undefined ? <AccountSwitch messages={messages} options={viewAs} /> : null}
          </div>
        )}
        notificationsHref={notificationsHref}
        notificationCount={notificationCount}
      />

      {/* One grid: operational cards, then money cards (only for viewers allowed to see money). */}
      <section className="metrics metrics-admin" aria-label={money.length > 0 ? `${copy.summaryLabel} · ${copy.moneyLabel}` : copy.summaryLabel}>
        {operational.map(card)}
        {money.map(card)}
      </section>

      <AdminDashboardReports
        locale={locale}
        messages={messages}
        summary={data?.summary ?? null}
        events={data?.events ?? null}
        filter={data?.filter ?? { branchId: "", period: DEFAULT_PERIOD }}
        generatedAt={data ? Date.parse(data.generatedAt) : 0}
        escalations={data?.escalations ?? null}
        extensions={data?.extensions ?? null}
        decisions={data?.decisions ?? null}
        holdRequests={holdRequests}
      />
    </>
  );
}
