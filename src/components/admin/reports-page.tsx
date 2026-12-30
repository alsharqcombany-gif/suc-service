import type { ReactNode } from "react";
import { ServerLink } from "@/components/offline/server-link";
import { ReportsEmployeesTable } from "@/components/admin/reports-employees-table";
import { ReportsFilters } from "@/components/admin/reports-filters";
import { ReportsMonthBar } from "@/components/admin/reports-month-bar";
import { ReportsOverview } from "@/components/admin/reports-overview";
import { ReportsDailyMonthTable } from "@/components/admin/reports-daily-month-table";
import { ReportsHistory } from "@/components/admin/reports-history";
import { ReportsDownloadMenu } from "@/components/admin/reports-download-menu";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { AccountsReport } from "@/components/wallet/accounts-report";
import {
  DEFAULT_REPORT_TAB,
  REPORT_TABS,
  isEmployeeRole,
  isReportFocus,
  isReportTab,
  reportsHref,
  riyadhDateKey,
  summarizeMonthDays,
  type EmployeeRole,
  type ReportFocus,
  type ReportTab,
} from "@/features/reports/model";
import { loadMonthReport, loadReportHistory, resolveReportPeriod, type ReportHistoryResult, type ReportLoadFailure } from "@/features/reports/server";
import { getDirection, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { TranslatedContent } from "@/components/i18n/translated-content";
import { Card } from "@/components/layout/card";

export type ReportsQuery = Readonly<{ tab?: string; month?: string; branch?: string; focus?: string; role?: string }>;

type Props = Readonly<{ locale: Locale; messages: Messages; query: ReportsQuery }>;

const ACTION = "/reports";

/**
 * Monthly reports with three tabs (Overview, Employees, Supervisor accounts). Data is
 * loaded and authorized on the server; money is included only with
 * `reports:financial`. Tab, month and filters live in the URL; the current
 * month reloads itself every minute (see ReportsMonthBar).
 */
export async function ReportsPage({ locale, messages, query }: Props) {
  const copy = messages.reportsPage;
  const tab: ReportTab = isReportTab(query.tab) ? query.tab : DEFAULT_REPORT_TAB;
  const { now, month, currentMonth, months, range } = resolveReportPeriod(query.month);
  const focus: ReportFocus = isReportFocus(query.focus) ? query.focus : "general";
  const role: EmployeeRole | null = tab === "employees" && isEmployeeRole(query.role) ? query.role : null;
  const branchParam = query.branch;
  const roleLabels = messages.navigation.roles;

  const monthBar = (
    <ReportsMonthBar
      locale={locale}
      copy={copy.monthly}
      month={month}
      currentMonth={currentMonth}
      months={months}
      tab={tab}
      branch={branchParam ?? null}
      focus={focus}
      role={role}
    />
  );
  const dir = getDirection(locale);
  const shell = (children: ReactNode, canDownload = false) => (
    <ReportsShell
      messages={messages}
      action={canDownload
        ? <div className="reports-header-actions">{monthBar}<ReportsDownloadMenu copy={copy.monthly} locale={locale} dir={dir} request={{ tab, month, branch: branchId, role }} /></div>
        : monthBar}
      tabs={<ReportsTabs copy={copy.monthly} active={tab} month={month} />}>
      <TranslatedContent locale={locale}>{children}</TranslatedContent>
    </ReportsShell>
  );

  // Supervisor accounts (2026-12-22): the month's bank account figures, no download.
  if (tab === "accounts") return shell(<AccountsReport locale={locale} messages={messages} month={month} />);

  const [result, history] = await Promise.all([
    loadMonthReport({ range, branch: branchParam }, locale, now),
    loadReportHistory().catch((): ReportHistoryResult => ({ ok: false, reason: "unavailable" })),
  ]);
  if (!result.ok) return shell(<ReportsError copy={copy} reason={result.reason} />);
  const { report, branchSummary, employees, branches, branchId, includeFinancial } = result.data;
  const previous = <ReportsHistory copy={copy} cancelLabel={messages.fleet.common.cancel} roleLabels={roleLabels} locale={locale} dir={dir} history={history} />;

  if (tab === "employees") {
    const filters = <ReportsFilters action={ACTION} tab={tab} month={month} branchId={branchId} branches={branches} role={role} roleLabels={roleLabels} copy={copy} />;
    const rows = role ? employees.filter((row) => row.role === role) : employees;
    return shell(
      <>
        <ReportsEmployeesTable locale={locale} copy={copy.monthly} roleLabels={roleLabels} rows={rows} toolbar={filters} />
        {previous}
      </>,
      rows.length > 0,
    );
  }

  if (report.rows.length === 0) {
    return shell(
      <>
        <Card as="article" span><div className="empty-state centered">
            <strong>{copy.emptyTitle}</strong>
            <p>{copy.emptyDescription}</p>
          </div></Card>
        {previous}
      </>,
    );
  }

  const filters = <ReportsFilters action={ACTION} tab={tab} month={month} branchId={branchId} branches={branches} copy={copy} />;
  return shell(
    <ReportsOverview locale={locale} copy={copy.monthly} summary={branchSummary} employees={employees}>
      <ReportsDailyMonthTable locale={locale} copy={copy.monthly} summary={summarizeMonthDays(report.rows, month)} today={riyadhDateKey(now)} includeFinancial={includeFinancial} toolbar={filters} />
      {previous}
    </ReportsOverview>,
    true,
  );
}

export function ReportsLoading({ messages }: Readonly<{ messages: Messages }>) {
  return (
    <ReportsShell messages={messages}>
      <Card as="article" span><div className="empty-state centered" role="status" aria-live="polite" aria-busy="true">
          <strong>{messages.reportsPage.loading}</strong>
        </div></Card>
    </ReportsShell>
  );
}

function ReportsError({ copy, reason }: Readonly<{ copy: Messages["reportsPage"]; reason: ReportLoadFailure }>) {
  return (
    <Card as="article" span><div className="empty-state centered" role="alert">
        <strong>{copy.errors[reason]}</strong>
        {reason === "unavailable" ? <a className="btn secondary" href={ACTION}>{copy.errors.retry}</a> : null}
      </div></Card>
  );
}

const TAB_ICONS: Record<ReportTab, ReactNode> = {
  overview: <path d="M3 11 12 4l9 7M5 10v10h5v-6h4v6h5V10" />,
  employees: <path d="M16 19v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6M21 19v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8" />,
  accounts: <path d="M3 10 12 4l9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18" />,
};

/** Tabs are links: each tab is its own URL, so it can be bookmarked and shared. */
function ReportsTabs({ copy, active, month }: Readonly<{ copy: Messages["reportsPage"]["monthly"]; active: ReportTab; month: string }>) {
  return (
    <nav className="reports-tabs" aria-label={copy.tabsLabel}>
      {REPORT_TABS.map((key) => (
        <ServerLink key={key} href={reportsHref({ tab: key, month })} className={key === active ? "is-active" : undefined} aria-current={key === active ? "page" : undefined}>
          <svg viewBox="0 0 24 24" aria-hidden="true">{TAB_ICONS[key]}</svg>
          {copy.tabs[key]}
        </ServerLink>
      ))}
    </nav>
  );
}

function ReportsShell({ messages, action, tabs, children }: Readonly<{ messages: Messages; action?: ReactNode; tabs?: ReactNode; children: ReactNode }>) {
  return (
    <>
      <DashboardHeader
        title={messages.navigation.adminPages.reports}
        description={messages.reportsPage.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={action}
      />
      <div className="reports-layout">
        {tabs}
        {children}
      </div>
    </>
  );
}
