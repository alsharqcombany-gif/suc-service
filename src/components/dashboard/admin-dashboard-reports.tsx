import type { Messages } from "@/i18n/types";

type AdminDashboardReportsProps = Readonly<{ messages: Messages }>;

export function AdminDashboardReports({ messages }: AdminDashboardReportsProps) {
  const reports = messages.adminDashboardReports;

  return (
    <section className="content-grid admin-dashboard-reports" aria-label={messages.navigation.adminPages.reports}>
      <article className="panel admin-report-panel">
        <header className="panel-head">
          <div className="panel-title">
            <h2>{reports.branchCompletionTitle}</h2>
            <p>{reports.branchCompletionDescription}</p>
          </div>
          <div className="segmented admin-report-periods" role="group" aria-label={reports.periodsLabel}>
            {reports.periods.map((period, index) => (
              <button type="button" key={period} disabled aria-pressed={index === 1} className={index === 1 ? "selected" : undefined}>
                {period}
              </button>
            ))}
          </div>
        </header>
        <div className="admin-report-chart admin-report-chart--bars" role="img" aria-label={`${reports.branchCompletionTitle}: ${reports.noDataTitle}`}>
          <svg viewBox="0 0 800 420" preserveAspectRatio="none" aria-hidden="true">
            <path d="M40 48H790M40 126H790M40 204H790M40 282H790M40 360H790" />
            <path className="admin-report-axis" d="M40 360H790" />
          </svg>
          <p><strong>{reports.noDataTitle}</strong><span>{reports.noDataDescription}</span></p>
        </div>
      </article>

      <article className="panel admin-report-panel">
        <header className="panel-head">
          <div className="panel-title">
            <h2>{reports.fleetStatusTitle}</h2>
            <p>{reports.fleetStatusDescription}</p>
          </div>
        </header>
        <ul className="admin-report-legend" aria-label={reports.fleetStatusTitle}>
          {reports.fleetStatuses.map((status) => <li key={status}>{status}</li>)}
        </ul>
        <div className="admin-report-chart admin-report-chart--fleet" role="img" aria-label={`${reports.fleetStatusTitle}: ${reports.noDataTitle}`}>
          <svg viewBox="0 0 300 300" aria-hidden="true">
            <circle cx="150" cy="150" r="108" />
          </svg>
          <p><strong>{reports.noDataTitle}</strong><span>{reports.noDataDescription}</span></p>
        </div>
      </article>
    </section>
  );
}
