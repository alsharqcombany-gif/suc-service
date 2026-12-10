import Link from "next/link";
import { AdminDashboardCharts } from "@/components/dashboard/admin-dashboard-charts";
import { fill, formatters } from "@/components/fleet/format";
import { cardCode } from "@/features/maintenance/model";
import type { AdminDashboardSummary } from "@/features/monitor/admin-dashboard";
import type { DashboardEvent } from "@/features/monitor/dashboard";
import type { EscalatedCard } from "@/features/monitor/server";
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
  /** Cards escalated to the Admin (late supervisor and Follow-up); null when unavailable. */
  escalations: EscalatedCard[] | null;
}>;

export function AdminDashboardReports({ locale, messages, summary, events, generatedAt, escalations }: AdminDashboardReportsProps) {
  const fleet = messages.fleet;
  const format = formatters(locale);
  const activity = messages.adminDashboardActivity;

  return (
    <>
      <AdminDashboardCharts locale={locale} messages={messages} summary={summary} />

      <section className="content-grid admin-dashboard-activity" aria-label={`${activity.activitiesTitle} ${activity.supportTitle}`}>
        <article className="panel admin-dashboard-activity-panel">
          <header className="panel-head">
            <div className="panel-title">
              <h2>{activity.activitiesTitle}</h2>
              <p>{activity.activitiesDescription}</p>
            </div>
          </header>
          {events && events.length > 0 ? (
            <div className="timeline">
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
            </div>
          ) : (
            <div className="empty-state centered admin-dashboard-activity-empty">
              <strong>{activity.activitiesEmpty}</strong>
            </div>
          )}
        </article>

        <article className="panel admin-dashboard-activity-panel">
          <header className="panel-head">
            <div className="panel-title">
              <h2>{activity.supportTitle}</h2>
              <p>{activity.supportDescription}</p>
            </div>
          </header>
          {escalations && escalations.length > 0 ? (
            <ul className="admin-escalation-list">
              {escalations.map((item) => (
                <li key={item.cardId}>
                  <Link href={`/branches/${item.branchId}/vehicles/${item.vehicleId}`} aria-label={fill(activity.escalationOpen, { plate: item.plate })}>
                    <strong><bdi>{cardCode(item.cardNumber)}</bdi> · <bdi>{item.plate}</bdi> — {activity.escalationReasons[item.reason]}</strong>
                    <small>
                      {item.branchName} · {item.supervisorName ? fill(activity.escalationSupervisor, { name: item.supervisorName }) : activity.escalationNoSupervisor}
                      {item.lateSince ? ` · ${fill(activity.escalationLate, { time: format.dateTime(item.lateSince) })}` : ""}
                    </small>
                    {item.requestedAt ? <small>{fill(activity.escalationRequested, { name: item.requestedBy ?? "—", time: format.dateTime(item.requestedAt) })}</small> : null}
                  </Link>
                  <span className="status sm tone-danger">{fill(activity.escalationSince, { time: format.ago(item.since, generatedAt) })}</span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty-state centered admin-dashboard-activity-empty">
              <strong>{escalations === null ? activity.escalationUnavailable : activity.supportEmpty}</strong>
            </div>
          )}
        </article>
      </section>
    </>
  );
}
