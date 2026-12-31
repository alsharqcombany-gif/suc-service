"use client";

import { useRouter } from "@/components/offline/router";
import { ServerLink, useServerView } from "@/components/offline/server-link";
import { formatMonthKey, isEarliestMonth, reportsHref, shiftMonth, type EmployeeRole, type ReportFocus, type ReportTab } from "@/features/reports/model";
import type { Messages } from "@/i18n/types";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";

/** How often the current month's figures are reloaded while the page is visible. */
const AUTO_REFRESH_MS = 60_000;

type Props = Readonly<{
  locale: string;
  copy: Messages["reportsPage"]["monthly"];
  month: string;
  currentMonth: string;
  months: readonly string[];
  tab: ReportTab;
  branch: string | null;
  focus: ReportFocus;
  role: EmployeeRole | null;
}>;

/**
 * Month navigation for the Reports page; the month lives in the URL. The
 * current month reloads its figures every minute while the page is visible,
 * and as soon as the page becomes visible again. Past months do not change.
 */
export function ReportsMonthBar({ locale, copy, month, currentMonth, months, tab, branch, focus, role }: Props) {
  const router = useRouter();
  const openView = useServerView();
  const live = month === currentMonth;
  const hrefFor = (key: string) => reportsHref({ tab, month: key, branch, focus, role });
  const previous = isEarliestMonth(month) ? null : shiftMonth(month, -1);
  const next = month >= currentMonth ? null : shiftMonth(month, 1);

  useSafeRefresh(AUTO_REFRESH_MS, { enabled: live, live: false });

  const chevronStart = <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>;
  const chevronEnd = <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>;

  return (
    <div className="reports-month-bar">
      {previous
        ? <ServerLink className="reports-month-step" href={hrefFor(previous)} aria-label={copy.previousMonth} title={copy.previousMonth}>{chevronStart}</ServerLink>
        : <span className="reports-month-step" aria-disabled="true">{chevronStart}</span>}
      <label className="reports-month-picker">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18M8 14h3M8 17h6" /></svg>
        <span aria-hidden="true">{formatMonthKey(month, locale)}</span>
        <select value={month} aria-label={copy.monthLabel} onChange={(event) => { const href = hrefFor(event.currentTarget.value); openView(href, () => router.push(href)); }}>
          {months.map((key) => <option key={key} value={key}>{formatMonthKey(key, locale)}</option>)}
        </select>
      </label>
      {next
        ? <ServerLink className="reports-month-step" href={hrefFor(next)} aria-label={copy.nextMonth} title={copy.nextMonth}>{chevronEnd}</ServerLink>
        : <span className="reports-month-step" aria-disabled="true">{chevronEnd}</span>}
    </div>
  );
}
