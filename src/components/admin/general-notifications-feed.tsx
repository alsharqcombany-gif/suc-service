import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  messages: Messages;
  urgentOnly: boolean;
  readEventIds: ReadonlySet<string>;
  onMarkRead: (eventId: string) => void;
  empty?: boolean;
}>;

function NotificationIcon({ category }: Readonly<{ category: keyof Messages["notificationsCenter"]["categories"] }>) {
  switch (category) {
    case "maintenance":
      return <><path d="M14 6a5 5 0 0 0-6 6L3 17l4 4 5-5a5 5 0 0 0 6-6l-3 3-4-4 3-3Z" /><path d="m5 19 1 1" /></>;
    case "workshop":
      return <><path d="M3 21h18M5 21V8l7-5 7 5v13M9 12h6M9 16h6" /></>;
    case "parts":
      return <><path d="m12 3 9 5v8l-9 5-9-5V8l9-5Z" /><path d="m3 8 9 5 9-5M12 13v8" /></>;
    case "trips":
      return <><path d="M4 19V5M20 19V5M4 7c4 0 4 4 8 4s4-4 8-4M4 17c4 0 4-4 8-4s4 4 8 4" /></>;
    case "approvals":
      return <><path d="M7 3h7l5 5v13H7zM14 3v6h5" /><path d="m10 15 2 2 4-4" /></>;
  }
  return null;
}

export function GeneralNotificationsFeed({ messages, urgentOnly, readEventIds, onMarkRead, empty = false }: Props) {
  const copy = messages.notificationsCenter;
  if (empty) return <div className="empty-state centered"><strong>{messages.dashboard.noDataTitle}</strong><p>{messages.dashboard.noDataDescription}</p></div>;
  const periods = ["today", "yesterday", "earlier"] as const;
  const events = urgentOnly ? copy.events.filter((event) => event.priority === "urgent") : copy.events;

  return (
    <div className="notification-feed">
        {periods.map((period) => {
          const periodEvents = events.filter((event) => event.period === period);
          if (periodEvents.length === 0) return null;

          return (
            <section className="notification-group" key={period} aria-labelledby={`notifications-${period}`}>
              <h3 className="notification-group-title" id={`notifications-${period}`}>{copy.periods[period]}</h3>
              <div className="notification-items">
                {periodEvents.map((event) => {
                  const isRead = event.state === "read" || readEventIds.has(event.id);
                  const isUrgent = event.priority === "urgent";

                  return (
                  <button
                    className={`notification-item ${isRead ? "read" : "unread"} ${isUrgent ? "urgent" : ""}`}
                    key={event.id}
                    type="button"
                    onClick={() => { if (!isRead) onMarkRead(event.id); }}
                    aria-label={`${event.title}. ${event.description}. ${event.time}. ${copy.stateLabels[isRead ? "read" : "unread"]}${isUrgent ? ` — ${copy.urgentLabel}` : ""}`}
                  >
                    <span className={`icon-tile ${isUrgent ? "tone-danger" : "tone-info"}`} aria-hidden="true">
                      <svg viewBox="0 0 24 24"><NotificationIcon category={event.category} /></svg>
                    </span>
                    <span className="notification-copy">
                      <strong>{event.title}</strong>
                      <small>{event.description}</small>
                    </span>
                    <time>{event.time}</time>
                    <span className={`unread-dot ${isUrgent ? "urgent" : ""}`} aria-hidden="true" />
                  </button>
                  );
                })}
              </div>
            </section>
          );
        })}
    </div>
  );
}
