import type { ReactNode } from "react";
import { TabbedCard } from "@/components/layout/tabs";
import { DASHBOARD_PAGE_SIZE } from "@/components/layout/load-more";
import { ActivityFeed } from "@/components/dashboard/activity-feed";
import { AdminDashboardCharts } from "@/components/dashboard/admin-dashboard-charts";
import { formatters } from "@/components/fleet/format";
import type { AdminDashboardSummary } from "@/features/monitor/admin-dashboard";
import { EscalationsList, ExtensionDecisions } from "@/components/delays/delay-list";
import type { DelayPage, ExtensionRequest } from "@/features/delays/model";
import type { ActivityPage, AdminDashboardData, AdminDashboardFilter } from "@/features/monitor/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";

type AdminDashboardReportsProps = Readonly<{
  locale: Locale;
  messages: Messages;
  /** Live figures for the charts; null when they could not be loaded. */
  summary: AdminDashboardSummary | null;
  /** The first page of recent maintenance card events (newest first); null when unavailable. */
  events: ActivityPage | null;
  /** The dashboard's branch and period: the activity and escalations follow it. */
  filter: AdminDashboardFilter;
  /** When the data was read, for relative times. */
  generatedAt: number;
  /** The first page of delays escalated to the Admin (level 3); null when unavailable. */
  escalations: DelayPage | null;
  /** Pending and recently decided extension requests; null when unavailable. */
  extensions: ExtensionRequest[] | null;
  decisions: AdminDashboardData["decisions"] | null;
  /** Workers' requests for a further hold, above the activity card. */
  holdRequests?: ReactNode;
}>;

export function AdminDashboardReports({ locale, messages, summary, events, filter, generatedAt, escalations, extensions, decisions, holdRequests }: AdminDashboardReportsProps) {
  const format = formatters(locale);
  const activity = messages.adminDashboardActivity;
  const delays = messages.delays;
  const hasExtensions = extensions !== null && extensions.length > 0 && decisions !== null;
  const pendingExtensions = extensions?.filter((request) => request.status === "pending").length ?? 0;

  return (
    <>
      <AdminDashboardCharts locale={locale} messages={messages} summary={summary} />

      <section className="content-grid admin-dashboard-activity" aria-label={`${activity.activitiesTitle} ${activity.supportTitle}`}>
        {holdRequests}
        {/* One card (user request 2026-12-13), two tabs (user request 2026-12-15): Activities and Extension requests. */}
        <TabbedCard
          id="admin-activity"
          sizeKey={`${filter.branchId}|${filter.period}`}
          title={activity.activitiesTitle}
          description={activity.activitiesDescription}
          tabsLabel={activity.tabsLabel}
          tabs={[
            {
              key: "activities",
              label: activity.activitiesTab,
              // Page by page from the server (2026-12-17): six rows first, "Load more" reads six more.
              content: events ? (
                <ActivityFeed locale={locale} messages={messages} id="admin-activity-list" initial={events} initialFilter={filter} now={generatedAt} cardLinks emptyText={activity.activitiesEmpty} />
              ) : (
                <div className="empty-state centered admin-dashboard-activity-empty"><strong>{activity.activitiesEmpty}</strong></div>
              ),
            },
            {
              key: "extensions",
              label: activity.extensionsTab,
              count: pendingExtensions > 0 ? format.number(pendingExtensions) : undefined,
              content: hasExtensions ? (
                <ExtensionDecisions
                  locale={locale}
                  messages={messages}
                  requests={extensions}
                  viewerId={decisions.viewerId}
                  canDecide={decisions.canDecide}
                  canOverride={decisions.canOverride}
                  links="admin"
                  pageSize={DASHBOARD_PAGE_SIZE}
                  id="admin-extensions-list"
                />
              ) : (
                <div className="empty-state centered admin-dashboard-activity-empty">
                  <strong>{extensions === null || decisions === null ? delays.dashboard.unavailable : activity.extensionsEmpty}</strong>
                </div>
              ),
            },
          ]}
        />

        <Card as="article" title={delays.dashboard.escalatedTitle} description={activity.supportDescription}>{escalations && escalations.items.length > 0 ? (
            <EscalationsList locale={locale} messages={messages} initial={escalations} branchId={filter.branchId} now={generatedAt} id="admin-escalations-list" />
          ) : (
            <div className="empty-state centered admin-dashboard-activity-empty">
              <strong>{escalations === null ? delays.dashboard.unavailable : delays.dashboard.empty}</strong>
            </div>
          )}</Card>
      </section>
    </>
  );
}
