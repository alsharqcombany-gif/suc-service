import { DashboardHeader } from "@/components/layout/dashboard-header";
import { AdminDashboardReports } from "@/components/dashboard/admin-dashboard-reports";
import type { Messages } from "@/i18n/types";
import type { DashboardKey } from "@/lib/roles";
import type { ReactNode } from "react";
import type { SupportTicketSummary } from "@/features/support/model";

type RoleDashboardProps = Readonly<{
  /** Follow-up has its own live dashboard (`components/followup`); the old placeholder version was retired. */
  role: Exclude<DashboardKey, "followup">;
  messages: Messages;
  notificationsHref?: string;
  notificationCount?: number;
  /** Role-specific live panel shown above the summary panels (Supervisor field work). */
  livePanel?: ReactNode;
  /** Admin dashboard: live active support tickets and the support page link. */
  supportTickets?: SupportTicketSummary[] | null;
  supportHref?: string;
}>;

export function RoleDashboard({ role, messages, notificationsHref, notificationCount, livePanel, supportTickets, supportHref }: RoleDashboardProps) {
  const copy = messages.roleDashboards[role];
  const roleName = messages.navigation.roles[role];
  const showControls = role === "admin";

  return (
    <>
      <DashboardHeader
        title={roleName}
        description={copy.description}
        messages={messages}
        showControls={showControls}
        notificationsHref={notificationsHref}
        notificationCount={notificationCount}
      />

      <section className="metrics" aria-label={copy.summaryLabel}>
        {role === "admin"
          ? messages.adminDashboardMetrics.map((metric) => (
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
            ))
          : copy.metrics.map((label) => (
              <article className="metric" key={label}>
                <div className="metric-head">
                  <span>{label}</span>
                  <span className="dots" aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</span>
                </div>
                <div className="metric-bottom">
                  <span className="metric-note">{messages.common.unavailable}</span>
                  <strong className="metric-value" aria-label={messages.common.unavailable}>—</strong>
                </div>
              </article>
            ))}
      </section>

      {role === "admin" && <AdminDashboardReports messages={messages} supportTickets={supportTickets} supportHref={supportHref} />}

      {livePanel ? <section className="content-grid" aria-label={messages.fieldPanel.title}>{livePanel}</section> : null}

      {role !== "admin" && (
        <section className="content-grid role-dashboard-panels" aria-label={copy.summaryLabel}>
          {copy.panels.map((panel, index) => (
            <article className={`panel${index === 2 ? " span-all" : ""}`} key={panel.title}>
              <header className="panel-head">
                <div className="panel-title">
                  <h2>{panel.title}</h2>
                  <p>{panel.description}</p>
                </div>
              </header>
              <div className="empty-state centered">
                <strong>{messages.dashboard.noDataTitle}</strong>
                <p>{messages.dashboard.noDataDescription}</p>
              </div>
            </article>
          ))}
        </section>
      )}

      {role !== "admin" && (
        <aside className="notice" aria-label={roleName}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
          <span>{copy.responsibility} {messages.common.demoNotice}</span>
        </aside>
      )}
    </>
  );
}
