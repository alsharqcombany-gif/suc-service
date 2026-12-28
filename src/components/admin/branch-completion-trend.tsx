import { fill, SAUDI_TIME_ZONE } from "@/components/fleet/format";
import type { BranchDirectoryRow } from "@/data/branch-directory";
import { getDirection, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";
import { CompletionRoles } from "./completion-roles";
import { TrendBadge } from "./trend-badge";

/**
 * The branch's rolling 30-day completion as it stood at the end of each of the
 * last 30 days (user decision 2026-12-13), with the change against the
 * previous 30 days. Same chart styles as the Admin dashboard's completion chart.
 */

// Geometry (SVG user units), as the dashboard's bar chart.
const WIDTH = 800;
const HEIGHT = 340;
// Wide enough for "100%" at the phone text size (30 units, responsive.css), so it never leaves the chart.
const AXIS_GUTTER = 96;
const EDGE = 24;
const PLOT_TOP = 24;
const PLOT_BOTTOM = 280;
const TICKS = [0, 25, 50, 75, 100];
/** A date label every this many days (the last day is always labelled). */
const LABEL_EVERY = 5;
/** Height of a day that had work but none of it clean, so 0% is visible and differs from a day without work. */
const ZERO_BAR = 4;

type Props = Readonly<{ locale: Locale; messages: Messages; branch: BranchDirectoryRow }>;

/** Signed percentage points, e.g. "+6%" / "−4%". */
export function signedChange(locale: Locale, change: number): string {
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(Math.abs(change) / 100);
  return `${change > 0 ? "+" : "−"}${pct}`;
}

/** The change against the previous 30 days as an arrow; null when either period has no work. */
export function CompletionChange({ locale, messages, branch }: Props) {
  const reports = messages.adminDashboardReports;
  const change = branch.completionChange;
  if (change == null) return null;
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const title = fill(messages.branchDirectory.completionPrevious, { rate: pct.format((branch.completionPrevious ?? 0) / 100) });
  return <TrendBadge reports={reports} change={change} text={signedChange(locale, change)} title={title} />;
}

export function BranchCompletionTrend({ locale, messages, branch }: Props) {
  const copy = messages.branchDirectory;
  const reports = messages.adminDashboardReports;
  const days = branch.completionDaily ?? null;
  const rtl = getDirection(locale) === "rtl";
  const number = new Intl.NumberFormat(locale);
  const pct = (value: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(value / 100);
  const dayLabel = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: SAUDI_TIME_ZONE });
  const hasWork = days !== null && days.some((day) => day.handled > 0);

  const columns = days?.length ?? 0;
  const plotStart = rtl ? EDGE : AXIS_GUTTER;
  const plotEnd = rtl ? WIDTH - AXIS_GUTTER : WIDTH - EDGE;
  const step = columns ? (plotEnd - plotStart) / columns : 0;
  const barWidth = Math.min(16, step * 0.6);
  // Reading order: the oldest day sits at the reading-start edge.
  const centerOf = (index: number) => (rtl ? plotEnd - step * (index + 0.5) : plotStart + step * (index + 0.5));
  const yOf = (rate: number) => PLOT_BOTTOM - (rate / 100) * (PLOT_BOTTOM - PLOT_TOP);
  const axisX = rtl ? plotEnd + 8 : plotStart - 8;
  const describe = (day: NonNullable<typeof days>[number]) => `${dayLabel.format(day.at)}: ${day.rate === null ? reports.completionNoWork : `${pct(day.rate)} · ${fill(reports.completionDetail, { completed: number.format(day.completed), handled: number.format(day.handled) })}`}`;
  const label = days === null ? `${copy.completionTrendTitle}: ${copy.completionTrendError}`
    : !hasWork ? `${copy.completionTrendTitle}: ${copy.completionTrendEmpty}`
    : `${copy.completionTrendTitle}: ${days.map(describe).join("، ")}`;

  return (
    <Card as="article" kind="content" className="admin-report-panel branch-trend-panel" title={copy.completionTrendTitle} description={copy.completionTrendDescription} actions={hasWork ? <span className="admin-report-trend"><CompletionChange locale={locale} messages={messages} branch={branch} /></span> : null}><div className="admin-report-chart admin-report-chart--bars" role="img" aria-label={label}>
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true" className={hasWork ? "admin-report-plot" : undefined}>
          {TICKS.map((tick) => (
            <g key={tick}>
              <path className={tick === 0 ? "admin-report-axis" : undefined} d={`M${plotStart} ${yOf(tick)}H${plotEnd}`} />
              {hasWork ? <text className="admin-report-tick" x={axisX} y={yOf(tick) + 4} direction="ltr" textAnchor={rtl ? "start" : "end"}>{pct(tick)}</text> : null}
            </g>
          ))}
          {hasWork ? days.map((day, index) => {
            const x = centerOf(index);
            const rate = day.rate ?? 0;
            const height = Math.max(PLOT_BOTTOM - yOf(rate), day.rate === 0 ? ZERO_BAR : 0);
            const labelled = index === columns - 1 || (columns - 1 - index) % LABEL_EVERY === 0;
            // The newest day sits at the reading-end edge: its label ends there instead of being centred past it.
            const newest = index === columns - 1;
            return (
              <g key={day.at}>
                <title>{describe(day)}</title>
                <rect className="admin-report-bar" x={x - barWidth / 2} y={PLOT_BOTTOM - height} width={barWidth} height={height} rx={Math.min(4, height / 2)} />
                {labelled ? <text className={`admin-report-label${(columns - 1 - index) % (LABEL_EVERY * 2) === 0 ? "" : " admin-report-label--minor"}`} x={newest ? (rtl ? plotStart : plotEnd) : x} y={PLOT_BOTTOM + 36} textAnchor={newest ? "end" : "middle"}>{dayLabel.format(day.at)}</text> : null}
              </g>
            );
          }) : null}
        </svg>
        {hasWork ? null : (
          <p role="status">
            <strong>{days === null ? copy.completionTrendError : copy.completionTrendEmpty}</strong>
          </p>
        )}
      </div>{hasWork && branch.completionRoles?.length ? <div className="completion-summary"><CompletionRoles locale={locale} messages={messages} roles={branch.completionRoles} /></div> : null}</Card>
  );
}
