import { DashboardHeader } from "@/components/layout/dashboard-header";
import { AdminDashboardFilters } from "@/components/dashboard/admin-dashboard-filters";
import { AdminDashboardReports } from "@/components/dashboard/admin-dashboard-reports";
import { AccountSwitch } from "@/components/view-as/account-switch";
import type { ViewAsOptions } from "@/features/view-as/server";
import type { FeedSummary } from "@/components/followup/followup-dashboard";
import type { AdminDashboardData } from "@/features/monitor/server";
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
}>;

/**
 * A figure on a summary card. `value: null` shows a dash (no data). A detail
 * that is `undefined` shows only its label; `null` shows a dash.
 */
type Figure = Readonly<{ value: string | null; details: readonly [string | null | undefined, string | null | undefined] }>;

const MONEY_METRICS: readonly AdminDashboardMetricId[] = ["totalCost", "paid", "outstanding"];

function figures(locale: Locale, data: AdminDashboardData | null, feed: FeedSummary | null): Record<AdminDashboardMetricId, Figure> {
  const count = new Intl.NumberFormat(locale);
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const money = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const percent = (value: number | null) => (value === null ? null : new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(value / 100));
  const n = (value: number | null | undefined) => (value === null || value === undefined ? null : count.format(value));
  const sar = (value: number | null | undefined) => (value === null || value === undefined ? null : money.format(value));
  const s = data?.summary;
  const f = data?.financial;
  return {
    vehicles: { value: n(s?.vehicles.total), details: [n(s?.vehicles.branches), n(s?.vehicles.atWorkshop)] },
    openCards: { value: n(s?.cards.open), details: [n(s?.cards.total), n(s?.cards.pastDue)] },
    alerts: { value: n(feed?.unread), details: [n(feed?.stalled), n(feed?.urgent)] },
    waitingWorkshop: { value: n(s?.waitingWorkshop.count), details: [n(s?.waitingWorkshop.pastDue), n(s?.waitingWorkshop.onHold)] },
    needsAction: { value: n(s?.needsAction.count), details: [n(s?.needsAction.urgent), n(s?.needsAction.high)] },
    // No stored service agreement: "within agreement" stays a dash.
    turnaround: { value: s?.turnaround.hours == null ? null : decimal.format(s.turnaround.hours), details: [n(s?.turnaround.centers), null] },
    branches: { value: n(s?.branches.active), details: [n(s?.branches.covered), undefined] },
    atWorkshop: { value: n(s?.atWorkshop.count), details: [percent(s?.atWorkshop.fleetPercent ?? null), undefined] },
    lateVehicles: { value: n(s?.lateVehicles.count), details: [n(s?.lateVehicles.needsFollowUp), undefined] },
    totalCost: { value: sar(f?.estimatedCostSar), details: [n(f?.branches), n(f?.vehicles)] },
    paid: { value: f ? sar(f.paidToDateSar) : null, details: [percent(f?.paidPercent ?? null), sar(f?.estimatedCostSar)] },
    outstanding: { value: sar(f?.outstandingSar), details: [percent(f?.outstandingPercent ?? null), sar(f?.estimatedCostSar)] },
  };
}

/**
 * The Admin dashboard. Follow-up and Maintenance Supervisor have their own
 * dashboards; Worker and Driver share `FieldDashboard`.
 */
export function AdminDashboard({ locale, messages, data, feed, notificationsHref, notificationCount, viewAs }: AdminDashboardProps) {
  const copy = messages.roleDashboards.admin;
  const values = figures(locale, data, feed);
  // Money cards are shown only to viewers allowed to see money (the server sends none otherwise).
  const metrics = messages.adminDashboardMetrics.filter((metric) => data === null || data.financial !== null || !MONEY_METRICS.includes(metric.id));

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

      <section className="metrics" aria-label={copy.summaryLabel}>
        {metrics.map((metric) => {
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
                <strong className="metric-value">
                  {figure.value ?? "—"}{metric.unit && <span className="metric-unit">{metric.unit}</span>}
                </strong>
              </div>
            </article>
          );
        })}
      </section>

      <AdminDashboardReports
        locale={locale}
        messages={messages}
        summary={data?.summary ?? null}
        events={data?.events ?? null}
        generatedAt={data ? Date.parse(data.generatedAt) : 0}
        escalations={data?.escalations ?? null}
      />
    </>
  );
}
