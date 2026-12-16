import { ActivityTabsPanel } from "@/components/dashboard/activity-tabs";
import { DASHBOARD_PAGE_SIZE, ProgressiveList } from "@/components/layout/load-more";
import { AdminDashboardCharts } from "@/components/dashboard/admin-dashboard-charts";
import { fill, formatters } from "@/components/fleet/format";
import { cardCode } from "@/features/maintenance/model";
import type { AdminDashboardSummary } from "@/features/monitor/admin-dashboard";
import type { DashboardEvent } from "@/features/monitor/dashboard";
import { DelayList, ExtensionDecisions } from "@/components/delays/delay-list";
import type { Delay, ExtensionRequest } from "@/features/delays/model";
import type { AdminDashboardData } from "@/features/monitor/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type AdminDashboardReportsProps = Readonly<{
  locale: Locale;
  messages: Messages;
  /** Live figures for the charts; null when they could not be loaded. */
  summary: AdminDashboardSummary | null;
  /** Recent maintenance card events (newest first); null when unavailable. */
  events: DashboardEvent[] | null;
  /** When the data was read, for relative times. */
  generatedAt: number;
  /** Delays escalated to the Admin (level 3); null when unavailable. */
  escalations: Delay[] | null;
  /** Pending and recently decided extension requests; null when unavailable. */
  extensions: ExtensionRequest[] | null;
  decisions: AdminDashboardData["decisions"] | null;
}>;

/** Activity rows per batch: the first batch and each "Load more" (2026-12-16). */
const ADMIN_ACTIVITY_PAGE = 8;

export function AdminDashboardReports({ locale, messages, summary, events, generatedAt, escalations, extensions, decisions }: AdminDashboardReportsProps) {
  const fleet = messages.fleet;
  const format = formatters(locale);
  const activity = messages.adminDashboardActivity;
  const delays = messages.delays;
  const hasEvents = events !== null && events.length > 0;
  const hasExtensions = extensions !== null && extensions.length > 0 && decisions !== null;
  const pendingExtensions = extensions?.filter((request) => request.status === "pending").length ?? 0;

  return (
    <>
      <AdminDashboardCharts locale={locale} messages={messages} summary={summary} />

      <section className="content-grid admin-dashboard-activity" aria-label={`${activity.activitiesTitle} ${activity.supportTitle}`}>
        {/* One card (user request 2026-12-13), two tabs (user request 2026-12-15): Activities and Extension requests. */}
        <ActivityTabsPanel
          title={activity.activitiesTitle}
          description={activity.activitiesDescription}
          label={activity.tabsLabel}
          tabs={[
            {
              key: "activities",
              label: activity.activitiesTab,
              content: hasEvents ? (
                <ProgressiveList className="timeline" id="admin-activity-list" pageSize={ADMIN_ACTIVITY_PAGE} locale={locale} messages={messages}>
                  {events.map((event) => {
                    const text = event.kind === "stage_changed" && event.fromStage && event.toStage
                      ? fill(fleet.detail.events.stage_changed, { from: fleet.stages[event.fromStage], to: fleet.stages[event.toStage] })
                      : fleet.detail.events[event.kind as keyof typeof fleet.detail.events] ?? event.kind;
                    return (
                      <div className="event" key={event.id}>
                        <div>
                          <strong>{cardCode(event.cardNumber)} · {event.plate} — {text}</strong>
                          <small>{event.actor} · {event.branchName} · {format.dateTime(event.createdAt)}</small>
                        </div>
                        <span className="event-time">{format.ago(event.createdAt, generatedAt)}</span>
                      </div>
                    );
                  })}
                </ProgressiveList>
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

        <article className="panel admin-dashboard-activity-panel dashboard-capped">
          <header className="panel-head">
            <div className="panel-title">
              <h2>{delays.dashboard.escalatedTitle}</h2>
              <p>{activity.supportDescription}</p>
            </div>
          </header>
          {escalations && escalations.length > 0 ? (
            <DelayList locale={locale} messages={messages} delays={escalations} now={generatedAt} links="admin" pageSize={DASHBOARD_PAGE_SIZE} id="admin-escalations-list" />
          ) : (
            <div className="empty-state centered admin-dashboard-activity-empty">
              <strong>{escalations === null ? delays.dashboard.unavailable : delays.dashboard.empty}</strong>
            </div>
          )}
        </article>
      </section>
    </>
  );
}
