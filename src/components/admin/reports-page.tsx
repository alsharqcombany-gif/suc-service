import type { ReactNode } from "react";
import { ReportsFilters } from "@/components/admin/reports-filters";
import { ReportsArchive } from "@/components/admin/reports-archive";
import { ReportsTable } from "@/components/admin/reports-table";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { MAX_RANGE_DAYS, isReportFocus, riyadhDateKey, type ReportFocus } from "@/features/reports/model";
import { loadBranchDailyReport } from "@/features/reports/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

export type ReportsQuery = Readonly<{ from?: string; to?: string; branch?: string; focus?: string }>;

type Props = Readonly<{ locale: Locale; messages: Messages; query: ReportsQuery }>;

/** Branch daily report: loaded and authorized on the server; money is included only with `reports:financial`. */
export async function ReportsPage({ locale, messages, query }: Props) {
  const copy = messages.reportsPage;
  const focus: ReportFocus = isReportFocus(query.focus) ? query.focus : "general";
  const today = riyadhDateKey(Date.now());
  const result = await loadBranchDailyReport({ ...query, from: query.from || today, to: query.to || today }, locale);
  const action = `/${locale}/admin/reports`;

  if (!result.ok) {
    return (
      <ReportsShell messages={messages}>
        <article className="panel span-all">
          <div className="empty-state centered" role="alert">
            <strong>{copy.errors[result.reason]}</strong>
            {result.reason === "unavailable" ? <a className="btn secondary" href={action}>{copy.errors.retry}</a> : null}
          </div>
        </article>
      </ReportsShell>
    );
  }

  const { report, branches, branchId, includeFinancial, rangeAdjusted } = result.data;
  const number = new Intl.NumberFormat(locale);
  const filters = <ReportsFilters
    action={action}
    from={report.range.from}
    to={report.range.to}
    branchId={branchId}
    branches={branches}
    focus={focus}
    copy={copy}
    rangeHint={copy.rangeHint.replace("{days}", number.format(MAX_RANGE_DAYS))}
    rangeAdjusted={rangeAdjusted}
  />;

  return (
    <ReportsShell messages={messages}>
      {report.rows.length === 0 ? <article className="panel span-all reports-filters-panel">{filters}</article> : null}

      {report.rows.length === 0 ? (
        <article className="panel span-all">
          <div className="empty-state centered">
            <strong>{copy.emptyTitle}</strong>
            <p>{copy.emptyDescription}</p>
          </div>
        </article>
      ) : (
        <>
          <ReportsTable locale={locale} copy={copy} rows={report.rows} focus={focus} includeFinancial={includeFinancial} toolbar={filters} />

          <ReportsArchive rows={report.rows} locale={locale} from={report.range.from} to={report.range.to} includeFinancial={includeFinancial} copy={copy} />
        </>
      )}
    </ReportsShell>
  );
}

export function ReportsLoading({ messages }: Readonly<{ messages: Messages }>) {
  return (
    <ReportsShell messages={messages}>
      <article className="panel span-all">
        <div className="empty-state centered" role="status" aria-live="polite" aria-busy="true">
          <strong>{messages.reportsPage.loading}</strong>
        </div>
      </article>
    </ReportsShell>
  );
}

function ReportsShell({ messages, children }: Readonly<{ messages: Messages; children: ReactNode }>) {
  return (
    <>
      <DashboardHeader
        title={messages.navigation.adminPages.reports}
        description={messages.reportsPage.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
      />
      <div className="reports-layout">{children}</div>
    </>
  );
}
