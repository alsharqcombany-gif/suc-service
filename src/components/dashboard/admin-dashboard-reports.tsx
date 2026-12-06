import Link from "next/link";
import type { SupportTicketSummary } from "@/features/support/model";
import type { Messages } from "@/i18n/types";

type AdminDashboardReportsProps = Readonly<{
  messages: Messages;
  /** Live active support tickets (newest activity first); null when unavailable. */
  supportTickets?: SupportTicketSummary[] | null;
  /** The viewer's Technical Support page. */
  supportHref?: string;
}>;

const SUPPORT_PREVIEW = 5;

export function AdminDashboardReports({ messages, supportTickets, supportHref }: AdminDashboardReportsProps) {
  const reports = messages.adminDashboardReports;
  const activity = messages.adminDashboardActivity;

  return (
    <>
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

      <section className="content-grid admin-dashboard-activity" aria-label={`${activity.activitiesTitle} ${activity.supportTitle}`}>
        <article className="panel admin-dashboard-activity-panel">
          <header className="panel-head">
            <div className="panel-title">
              <h2>{activity.activitiesTitle}</h2>
              <p>{activity.activitiesDescription}</p>
            </div>
          </header>
          <div className="empty-state centered admin-dashboard-activity-empty">
            <strong>{activity.activitiesEmpty}</strong>
          </div>
        </article>

        <article className="panel admin-dashboard-activity-panel">
          <header className="panel-head">
            <div className="panel-title">
              <h2>{activity.supportTitle}</h2>
              <p>{activity.supportDescription}</p>
            </div>
          </header>
          {supportTickets && supportTickets.length > 0 && supportHref ? (
            <>
              <ul className="admin-support-list">
                {supportTickets.slice(0, SUPPORT_PREVIEW).map((ticket) => (
                  <li key={ticket.id}>
                    <Link href={`${supportHref}?ticket=${encodeURIComponent(ticket.id)}`}>
                      <strong>{ticket.subject}</strong>
                      <span>{messages.supportPage.ticketNumber.replace("{number}", String(ticket.number))} · {ticket.createdByName}</span>
                    </Link>
                    <span className={`status sm ${ticket.status === "open" ? "tone-info" : "tone-warning"}`}>{messages.supportPage.statuses[ticket.status]}</span>
                  </li>
                ))}
              </ul>
              <Link className="text-link admin-support-more" href={supportHref}>{messages.supportPage.viewAll}</Link>
            </>
          ) : (
            <div className="empty-state centered admin-dashboard-activity-empty">
              <strong>{activity.supportEmpty}</strong>
              {supportHref ? <Link className="text-link" href={supportHref}>{messages.supportPage.viewAll}</Link> : null}
            </div>
          )}
        </article>
      </section>
    </>
  );
}
