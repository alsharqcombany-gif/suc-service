import { DashboardHeader } from "@/components/layout/dashboard-header";
import type { Messages } from "@/i18n/types";
import type { FieldRoleKey } from "@/lib/roles";
import type { ReactNode } from "react";

type FieldDashboardProps = Readonly<{
  /** The field dashboard being shown; selects its copy. */
  role: FieldRoleKey;
  messages: Messages;
  /** Role-specific live panels (see `features/field/dashboard.ts`), shown above the summary panels. */
  livePanels?: ReactNode;
}>;

/**
 * The shared Worker and Driver dashboard. Layout and behavior are the same for
 * both roles; the copy comes from `messages.roleDashboards[role]` and the live
 * panels are chosen by the caller from the role-aware field config.
 */
export function FieldDashboard({ role, messages, livePanels }: FieldDashboardProps) {
  const copy = messages.roleDashboards[role];
  const roleName = messages.navigation.roles[role];

  return (
    <>
      <DashboardHeader title={roleName} description={copy.description} messages={messages} showControls={false} compact={false} />

      <section className="metrics" aria-label={copy.summaryLabel}>
        {copy.metrics.map((label) => (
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

      {livePanels ? <section className="content-grid" aria-label={messages.fieldPanel.title}>{livePanels}</section> : null}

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

      <aside className="notice" aria-label={roleName}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
        <span>{copy.responsibility} {messages.common.demoNotice}</span>
      </aside>
    </>
  );
}
