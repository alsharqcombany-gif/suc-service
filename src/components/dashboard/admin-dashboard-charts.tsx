"use client";

import { useRouter } from "@/components/offline/router";
import { useState, type MouseEvent, type ReactNode } from "react";
import { branchHref } from "@/components/admin/branch-people";
import { TrendBadge } from "@/components/admin/trend-badge";
import { fill, SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { COMPLETION_PERIODS, type AdminDashboardSummary, type BranchCompletion, type CompletionPeriod } from "@/features/monitor/admin-dashboard";
import { getDirection, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";
import { useContentText } from "@/components/i18n/content-text";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  /** Null when the data could not be loaded: the charts show their empty state. */
  summary: AdminDashboardSummary | null;
}>;

// Bar chart geometry (SVG user units).
const WIDTH = 800;
const HEIGHT = 420;
// The value axis sits on the reading-start side; the plot takes the rest.
const AXIS_GUTTER = 72;
const EDGE = 24;
const PLOT_TOP = 36;
const PLOT_BOTTOM = 280;
const TICKS = [0, 25, 50, 75, 100];
// Pie geometry (prototype: a full pie, clockwise from 12 o'clock, percentages inside the slices).
const CENTER = 150;
const RADIUS = 140;
const LABEL_RADIUS = RADIUS * 0.6;
/** Slices smaller than this share get no inner label (it would not fit); the legend still shows them. */
const MIN_LABEL_SHARE = 0.06;
const FLEET_KEYS = ["operational", "in-shop", "attention"] as const;

/**
 * Point on the circle at a share of a full turn, clockwise from the top. Rounded: the server's and
 * the browser's sin/cos differ in the last digits, which made the SVG paths a hydration mismatch.
 */
function pointAt(share: number, radius: number): [number, number] {
  const angle = share * 2 * Math.PI;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return [round(CENTER + radius * Math.sin(angle)), round(CENTER - radius * Math.cos(angle))];
}

/** An arrow up or down, 14 units tall, its middle at x and its top at y. */
function arrowAt(x: number, y: number, up: boolean): string {
  return up ? `M${x} ${y + 14}V${y}M${x - 6} ${y + 6}L${x} ${y}L${x + 6} ${y + 6}` : `M${x} ${y}V${y + 14}M${x - 6} ${y + 8}L${x} ${y + 14}L${x + 6} ${y + 8}`;
}

function NoData({ messages, description }: Readonly<{ messages: Messages; description?: string }>) {
  const reports = messages.adminDashboardReports;
  return <p><strong>{reports.noDataTitle}</strong><span>{description ?? reports.noDataDescription}</span></p>;
}

export function AdminDashboardCharts({ locale, messages, summary }: Props) {
  const tx = useContentText();
  const reports = messages.adminDashboardReports;
  const [period, setPeriod] = useState<CompletionPeriod>("week");
  const router = useRouter();
  const openBranch = (event: MouseEvent, branchId: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    router.push(branchHref(branchId));
  };
  const number = new Intl.NumberFormat(locale);
  const pct = (value: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(value / 100);
  const rtl = getDirection(locale) === "rtl";

  const failed = summary !== null && summary.completion === null;
  const rows = summary?.completion?.[period] ?? [];
  // One branch in scope (filtered, or the only one): its rate over time instead of a single bar.
  const single = rows.length === 1;
  const points = single ? summary?.trend?.[period] ?? [] : [];
  const hasWork = single ? points.some((point) => point.handled > 0) : rows.some((row) => row.handled > 0);
  const columns = single ? points.length : rows.length;
  const linked = hasWork && !single;
  const plotStart = rtl ? EDGE : AXIS_GUTTER;
  const plotEnd = rtl ? WIDTH - AXIS_GUTTER : WIDTH - EDGE;
  const step = columns ? (plotEnd - plotStart) / columns : 0;
  const barWidth = Math.min(36, step * 0.6);
  // Reading order: the first branch sits at the reading-start edge.
  const centerOf = (index: number) => (rtl ? plotEnd - step * (index + 0.5) : plotStart + step * (index + 0.5));
  const yOf = (rate: number) => PLOT_BOTTOM - (rate / 100) * (PLOT_BOTTOM - PLOT_TOP);
  const axisX = rtl ? plotEnd + 8 : plotStart - 8;

  // Trend: parts are labelled by their last day (by month for the year), in Saudi time. One that has not begun keeps only its label.
  const slotLabel = new Intl.DateTimeFormat(locale, period === "year" ? { month: "short", timeZone: SAUDI_TIME_ZONE } : { day: "numeric", month: "short", timeZone: SAUDI_TIME_ZONE });
  // Up or down (user request 2026-12-28): against the same point of the period before, for one branch and for each.
  const change = single ? rows[0].change : null;
  const signed = (value: number) => `${value > 0 ? "+" : "−"}${pct(Math.abs(value))}`;
  const trendText = change === null ? null
    : change > 0 ? fill(reports.trendUp, { change: signed(change) })
    : change < 0 ? fill(reports.trendDown, { change: signed(change) })
    : reports.trendFlat;
  const since = (row: BranchCompletion) => (row.previousRate === null ? undefined : fill(reports.completionBefore, { rate: pct(row.previousRate) }));
  const share = (result: Readonly<{ completed: number; handled: number }>) => fill(reports.completionDetail, { completed: number.format(result.completed), handled: number.format(result.handled) });
  // The rate is earned day by day, so the day the period has come to is said beside it (user request 2026-12-28).
  const progress = summary?.progress[period];
  const soFar = progress ? ` · ${fill(reports.completionProgress, { day: number.format(progress.day), days: number.format(progress.days) })}` : "";
  const chartTitle = single ? fill(reports.trendTitle, { branch: tx(rows[0].name) }) : reports.branchCompletionTitle;
  const chartLabel = !hasWork
    ? `${chartTitle}: ${failed ? reports.completionFailed : reports.noDataTitle}`
    : single
      ? `${chartTitle}: ${points.filter((point) => point.begun).map((point) => `${slotLabel.format(point.end)} ${point.rate === null ? reports.completionNoWork : pct(point.rate)}`).join("، ")}${trendText ? ` · ${trendText}` : ""}`
      : `${chartTitle}: ${rows.map((row) => `${tx(row.name)} ${row.rate === null ? reports.completionNoWork : pct(row.rate)}`).join("، ")}`;

  const fleet = summary?.fleetStatus;

  return (
    <section className="content-grid admin-dashboard-reports" aria-label={messages.navigation.adminPages.reports}>
      <Card as="article" kind="content" className="admin-report-panel" title={chartTitle} description={<>{single ? reports.trendDescription : reports.branchCompletionDescription}{soFar}</>} actions={<>{single && hasWork && change !== null ? <TrendBadge reports={reports} change={change} text={signed(change)} title={since(rows[0])} className="admin-report-trend" /> : null}<div className="segmented admin-report-periods" role="group" aria-label={reports.periodsLabel}>
            {COMPLETION_PERIODS.map((key, index) => (
              <button type="button" key={key} aria-pressed={key === period} className={key === period ? "selected" : undefined} onClick={() => setPeriod(key)} disabled={!summary}>
                {reports.periods[index]}
              </button>
            ))}
          </div></>}>{/* Branch bars link to the branch page (user request 2026-12-13): the chart is then a group of links, not an image. */}<div
          className="admin-report-chart admin-report-chart--bars"
          role={linked ? "group" : "img"}
          aria-label={chartLabel}
        >
          <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="xMidYMid meet" aria-hidden={linked ? undefined : "true"} className={hasWork ? "admin-report-plot" : undefined}>
            {TICKS.map((tick) => (
              <g key={tick} aria-hidden="true">
                <path className={tick === 0 ? "admin-report-axis" : undefined} d={`M${plotStart} ${yOf(tick)}H${plotEnd}`} />
                {hasWork ? <text className="admin-report-tick" x={axisX} y={yOf(tick) + 4} direction="ltr" textAnchor={rtl ? "start" : "end"}>{pct(tick)}</text> : null}
              </g>
            ))}
            {hasWork && single ? (
              <>
                {points.map((point, index) => {
                  const x = centerOf(index);
                  // A slot without work keeps its place with a dash: 0% would say that all of its work had problems.
                  const rate = point.rate ?? 0;
                  return (
                    <g key={point.end}>
                      {point.begun ? <title>{`${slotLabel.format(point.end)}: ${point.rate === null ? reports.completionNoWork : `${pct(point.rate)} · ${share(point)}`}`}</title> : null}
                      <rect className="admin-report-bar" x={x - barWidth / 2} y={yOf(rate)} width={barWidth} height={Math.max(PLOT_BOTTOM - yOf(rate), 0)} rx={6} />
                      <text className={`admin-report-value${point.rate === null ? " admin-report-value--empty" : ""}`} x={x} y={yOf(rate) - 8} textAnchor="middle">{point.rate === null ? (point.begun ? "—" : "") : pct(rate)}</text>
                      <text className="admin-report-label" x={x} y={PLOT_BOTTOM + 26} textAnchor="middle">{slotLabel.format(point.end)}</text>
                    </g>
                  );
                })}
              </>
            ) : hasWork ? rows.map((row, index) => {
              const x = centerOf(index);
              const labelY = PLOT_BOTTOM + 14;
              const href = branchHref(row.branchId);
              const summaryText = `${tx(row.name)}: ${row.rate === null ? reports.completionNoWork : `${pct(row.rate)} · ${share(row)}`}`;
              return (
                <a
                  key={row.branchId}
                  className="admin-report-link"
                  href={href}
                  aria-label={summaryText}
                  onClick={(event) => openBranch(event, row.branchId)}
                >
                  <title>{summaryText}</title>
                  {/* The whole column, label included, is the click target. */}
                  <rect className="admin-report-hit" x={x - step / 2} y={PLOT_TOP} width={step} height={HEIGHT - PLOT_TOP} />
                  {row.rate !== null ? (
                    <>
                      <rect className="admin-report-bar" x={x - barWidth / 2} y={yOf(row.rate)} width={barWidth} height={Math.max(PLOT_BOTTOM - yOf(row.rate), 0)} rx={6} />
                      <text className="admin-report-value" x={x} y={yOf(row.rate) - 8} textAnchor="middle">{pct(row.rate)}</text>
                      {row.change ? <path className={`admin-report-change ${row.change > 0 ? "is-up" : "is-down"}`} d={arrowAt(x, yOf(row.rate) - 34, row.change > 0)} /> : null}
                    </>
                  ) : (
                    <text className="admin-report-value admin-report-value--empty" x={x} y={PLOT_BOTTOM - 8} textAnchor="middle">—</text>
                  )}
                  <text className="admin-report-label" x={x} y={labelY} textAnchor="end" transform={`rotate(${rtl ? 45 : -45} ${x} ${labelY})`}>
                    {row.name.length > 18 ? `${tx(row.name).slice(0, 17)}…` : tx(row.name)}
                  </text>
                </a>
              );
            }) : null}
          </svg>
          {hasWork ? null : failed ? <p role="status"><strong>{reports.completionFailed}</strong></p> : <NoData messages={messages} description={reports.completionEmpty} />}
        </div>{/* Phones (user request 2026-12-14): the same figures as horizontal bars that fit the screen, instead of
            the column chart scrolling sideways. Shown ≤ 760px only (responsive.css); the chart above is hidden there. */}{hasWork ? (
          <ol className="admin-report-rows" aria-label={chartTitle}>
            {single ? points.filter((point) => point.begun).map((point) => (
              <li key={point.end}>
                <ReportRow
                  label={slotLabel.format(point.end)}
                  rate={point.rate}
                  value={point.rate === null ? "—" : pct(point.rate)}
                  title={`${slotLabel.format(point.end)}: ${point.rate === null ? reports.completionNoWork : `${pct(point.rate)} · ${share(point)}`}`}
                />
              </li>
            )) : rows.map((row) => {
              const href = branchHref(row.branchId);
              const summaryText = `${tx(row.name)}: ${row.rate === null ? reports.completionNoWork : `${pct(row.rate)} · ${share(row)}`}`;
              return (
                <li key={row.branchId}>
                  <a
                    href={href}
                    aria-label={summaryText}
                    onClick={(event) => openBranch(event, row.branchId)}
                  >
                    <ReportRow label={tx(row.name)} rate={row.rate} value={row.rate === null ? "—" : pct(row.rate)} title={summaryText} badge={row.change ? <TrendBadge reports={reports} change={row.change} text={signed(row.change)} title={since(row)} /> : null} />
                  </a>
                </li>
              );
            })}
          </ol>
        ) : null}</Card>

      <FleetStatusPanel
        locale={locale}
        messages={messages}
        title={reports.fleetStatusTitle}
        description={reports.fleetStatusDescription}
        values={fleet ? [fleet.operational, fleet.inMaintenance, fleet.needsFollowUp] : null}
      />
    </section>
  );
}

/** One phone row: label, a track filled to the rate, and the value. */
function ReportRow({ label, rate, value, title, badge }: Readonly<{ label: string; rate: number | null; value: string; title: string; badge?: ReactNode }>) {
  return (
    <span className="admin-report-row" title={title}>
      <span className="admin-report-row-label">{label}</span>
      <span className={`admin-report-row-value${rate === null ? " is-empty" : ""}`}>{badge}{value}</span>
      <span className="admin-report-row-track" aria-hidden="true">
        {rate !== null ? <span style={{ inlineSize: `${Math.max(0, Math.min(100, rate))}%` }} /> : null}
      </span>
    </span>
  );
}

/**
 * Vehicles by status as a pie (operational, in maintenance, needs follow-up),
 * shared by the Admin dashboard (every branch) and the branch page (one branch).
 * `values` is null when the counts could not be loaded.
 */
export function FleetStatusPanel({ locale, messages, title, description, values }: Readonly<{
  locale: Locale;
  messages: Messages;
  title: string;
  description: string;
  values: readonly [number, number, number] | null;
}>) {
  const reports = messages.adminDashboardReports;
  const number = new Intl.NumberFormat(locale);
  const pct = (value: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(value / 100);
  const fleetValues = values ?? [0, 0, 0];
  const fleetTotal = fleetValues.reduce((sum, value) => sum + value, 0);
  const shareOf = (value: number) => (fleetTotal ? value / fleetTotal : 0);
  // Each slice starts where the ones before it end (clockwise from the top).
  const slices = fleetValues.map((value, index) => {
    const share = shareOf(value);
    const start = fleetValues.slice(0, index).reduce((sum, previous) => sum + shareOf(previous), 0);
    return { key: FLEET_KEYS[index], value, share, start, percent: Math.round(share * 100) };
  });
  const fleetLabel = reports.fleetStatuses.map((status, index) => `${status} ${number.format(fleetValues[index])} (${pct(slices[index].percent)})`).join("، ");

  return (
    <Card as="article" kind="content" className="admin-report-panel" title={title} description={description} actions={fleetTotal ? <span className="status sm tone-info">{fill(reports.fleetTotal, { count: number.format(fleetTotal) })}</span> : null}><div className="admin-report-chart admin-report-chart--fleet" role="img" aria-label={`${title}: ${fleetTotal ? fleetLabel : reports.noDataTitle}`}>
        {fleetTotal ? (
          <>
            <ul className="admin-report-legend" aria-hidden="true">
              {reports.fleetStatuses.map((status, index) => (
                <li key={status} className={`admin-report-legend--${FLEET_KEYS[index]}`}>{status} · {pct(slices[index].percent)}</li>
              ))}
            </ul>
            <svg viewBox="0 0 300 300" aria-hidden="true" className="admin-report-pie">
              {slices.map((slice) => {
                if (slice.share <= 0) return null;
                const className = `admin-report-slice admin-report-slice--${slice.key}`;
                if (slice.share >= 1) return <circle key={slice.key} className={className} cx={CENTER} cy={CENTER} r={RADIUS} />;
                const [x1, y1] = pointAt(slice.start, RADIUS);
                const [x2, y2] = pointAt(slice.start + slice.share, RADIUS);
                const large = slice.share > 0.5 ? 1 : 0;
                return <path key={slice.key} className={className} d={`M${CENTER} ${CENTER}L${x1} ${y1}A${RADIUS} ${RADIUS} 0 ${large} 1 ${x2} ${y2}Z`} />;
              })}
              {slices.map((slice) => {
                if (slice.share < MIN_LABEL_SHARE) return null;
                const [x, y] = slice.share >= 1 ? [CENTER, CENTER] : pointAt(slice.start + slice.share / 2, LABEL_RADIUS);
                return <text key={slice.key} className="admin-report-pie-value" x={x} y={y} textAnchor="middle" dominantBaseline="central">{pct(slice.percent)}</text>;
              })}
            </svg>
          </>
        ) : (
          <svg viewBox="0 0 300 300" aria-hidden="true">
            <circle cx="150" cy="150" r="108" />
          </svg>
        )}
        {fleetTotal ? null : <NoData messages={messages} />}
      </div></Card>
  );
}
