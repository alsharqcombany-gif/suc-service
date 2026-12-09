import { DashboardHeader } from "@/components/layout/dashboard-header";
import { AdminDashboardReports } from "@/components/dashboard/admin-dashboard-reports";
import type { Messages } from "@/i18n/types";
import type { SupportTicketSummary } from "@/features/support/model";

type AdminDashboardProps = Readonly<{
  messages: Messages;
  notificationsHref?: string;
  notificationCount?: number;
  /** Live active support tickets and the support page link. */
  supportTickets?: SupportTicketSummary[] | null;
  supportHref?: string;
}>;

/**
 * The Admin dashboard. Follow-up and Maintenance Supervisor have their own
 * dashboards; Worker and Driver share `FieldDashboard`.
 */
export function AdminDashboard({ messages, notificationsHref, notificationCount, supportTickets, supportHref }: AdminDashboardProps) {
  const copy = messages.roleDashboards.admin;

  return (
    <>
      <DashboardHeader
        title={messages.navigation.roles.admin}
        description={copy.description}
        messages={messages}
        showControls
        notificationsHref={notificationsHref}
        notificationCount={notificationCount}
      />

      <section className="metrics" aria-label={copy.summaryLabel}>
        {messages.adminDashboardMetrics.map((metric) => (
          <article className="metric" key={metric.label}>
            <div className="metric-head">
              <span>{metric.label}</span>
              <span className="dots" aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</span>
            </div>
            <div className="metric-bottom">
              <span className="metric-note">
                {metric.details.map((detail) => <span key={detail}><b>—</b>{detail}</span>)}
              </span>
              <strong className="metric-value" aria-label={messages.common.unavailable}>
                —{metric.unit && <span className="metric-unit">{metric.unit}</span>}
              </strong>
            </div>
          </article>
        ))}
      </section>

      <AdminDashboardReports messages={messages} supportTickets={supportTickets} supportHref={supportHref} />
    </>
  );
}
