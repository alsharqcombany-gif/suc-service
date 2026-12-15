import { FEED_TIME_ZONE, feedPeriod, isAlarming, type FeedItem } from "@/features/notifications/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  messages: Messages;
  locale: Locale;
  /** null: the feed is not available to this account (shows the empty state). */
  items: readonly FeedItem[] | null;
  /** Server time of the feed; relative times are measured from it. */
  generatedAt: string;
  urgentOnly: boolean;
  /** Clicked: marks it read (and opens the conversation for a message). */
  onOpen: (item: FeedItem) => void;
  /** Marks an alarming urgent item read on its own (stops its repeating alarm). */
  onAcknowledge?: (item: FeedItem) => void;
}>;

/** Title and description in the reader's language. */
export function describe(item: FeedItem, messages: Messages, locale: Locale): { title: string; description: string } {
  const copy = messages.notificationsCenter;
  const number = new Intl.NumberFormat(locale);
  switch (item.source) {
    case "message":
      return {
        title: (item.unreadCount > 1 ? copy.messagesTitle.replace("{count}", number.format(item.unreadCount)) : copy.messageTitle).replace("{name}", item.senderName),
        description: item.preview,
      };
    case "delay": {
      const feed = messages.delays.feed;
      const type = messages.delays.types[item.type];
      const template = item.kind === "maintenance" ? (item.mine ? feed.maintenanceMine : feed.maintenance) : (item.mine ? feed.roadMine : feed.road);
      return {
        title: template.replace("{number}", item.number === null ? "—" : String(item.number)).replace("{type}", type),
        description: [
          messages.delays.levelLabel.replace("{level}", number.format(item.level)).replace("{who}", messages.delays.levels[item.level]),
          item.paused ? feed.paused : null,
          item.reason,
          item.responsible && !item.mine ? feed.responsible.replace("{name}", item.responsible) : null,
          item.vehicle,
          item.branch,
        ].filter(Boolean).join(" · "),
      };
    }
    case "extension": {
      const feed = messages.delays.feed;
      const template = item.state === "pending" ? feed.extensionPending : item.state === "approved" ? feed.extensionApproved : feed.extensionRejected;
      return {
        title: template.replace("{number}", item.number === null ? "—" : String(item.number)).replace("{date}", deadlineLabel(item.requestedDueAt, locale)),
        description: [item.mine ? null : feed.by.replace("{name}", item.requester), item.vehicle].filter(Boolean).join(" · "),
      };
    }
    case "task": {
      const due = item.dueAt ? deadlineLabel(item.dueAt, locale) : "—";
      const key = item.alert === "late" && item.mine ? "lateMine" : item.alert;
      return {
        title: copy.taskAlerts[key].replace("{name}", item.person ?? "—").replace("{deadline}", due),
        description: [item.description, item.alert !== "late" && item.dueAt ? copy.taskDue.replace("{deadline}", due) : null].filter(Boolean).join(" · "),
      };
    }
    case "support":
      return { title: copy.staleSupportTitle.replace("{days}", number.format(item.idleDays)), description: item.subject };
    case "direct":
      // A task notification stores only the task's text: say what it is, the text below.
      if (item.entityType === "assigned_task") return { title: copy.taskAssignedTitle, description: [item.title, item.body].filter(Boolean).join(" · ") };
      return { title: item.title, description: item.body ?? "" };
    case "ticket":
      return {
        title: (item.isNew ? copy.ticketNewTitle : copy.ticketActivityTitle).replace("{number}", `#${number.format(item.number)}`),
        description: [item.subject, item.requester].filter(Boolean).join(" · "),
      };
  }
}

/** A deadline: date and time in Saudi time. */
function deadlineLabel(value: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: FEED_TIME_ZONE }).format(Date.parse(value));
}

/** "an hour ago" today, "yesterday", otherwise the date (Saudi time). */
export function timeLabel(at: number, now: number, locale: Locale): string {
  const period = feedPeriod(at, now);
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (period === "today") {
    const minutes = Math.max(0, Math.floor((now - at) / 60_000));
    return minutes < 60 ? relative.format(-minutes, "minute") : relative.format(-Math.floor(minutes / 60), "hour");
  }
  if (period === "yesterday") return relative.format(-1, "day");
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone: FEED_TIME_ZONE }).format(at);
}

export function NotificationIcon({ category }: Readonly<{ category: keyof Messages["notificationsCenter"]["categories"] }>) {
  switch (category) {
    case "maintenance":
      return <><path d="M14 6a5 5 0 0 0-6 6L3 17l4 4 5-5a5 5 0 0 0 6-6l-3 3-4-4 3-3Z" /><path d="m5 19 1 1" /></>;
    case "workshop":
      return <><path d="M3 21h18M5 21V8l7-5 7 5v13M9 12h6M9 16h6" /></>;
    case "parts":
      return <><path d="m12 3 9 5v8l-9 5-9-5V8l9-5Z" /><path d="m3 8 9 5 9-5M12 13v8" /></>;
    case "trips":
      return <><path d="M4 19V5M20 19V5M4 7c4 0 4 4 8 4s4-4 8-4M4 17c4 0 4-4 8-4s4 4 8 4" /></>;
    case "messages":
      return <><path d="M4 5h16v11H8l-4 4z" /><path d="M8 9h8M8 12h5" /></>;
    case "support":
      return <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17h.01" /></>;
    case "tasks":
      return <><path d="M9 4h6v3H9zM7 5H5v16h14V5h-2" /><path d="m9 14 2 2 4-4" /></>;
    case "approvals":
      return <><path d="M7 3h7l5 5v13H7zM14 3v6h5" /><path d="m10 15 2 2 4-4" /></>;
  }
  return null;
}

export function GeneralNotificationsFeed({ messages, locale, items, generatedAt, urgentOnly, onOpen, onAcknowledge }: Props) {
  const copy = messages.notificationsCenter;
  const periods = ["today", "yesterday", "earlier"] as const;
  const now = Date.parse(generatedAt);
  const events = (items ?? []).filter((item) => !urgentOnly || item.priority === "urgent");
  if (items === null) return <div className="empty-state centered"><strong>{messages.dashboard.noDataTitle}</strong><p>{messages.dashboard.noDataDescription}</p></div>;
  if (events.length === 0) return <div className="empty-state centered"><strong>{copy.emptyTitle}</strong><p>{copy.emptyDescription}</p></div>;

  return (
    <div className="notification-feed">
        {periods.map((period) => {
          const periodEvents = events.filter((event) => feedPeriod(Date.parse(event.occurredAt), now) === period);
          if (periodEvents.length === 0) return null;

          return (
            <section className="notification-group" key={period} aria-labelledby={`notifications-${period}`}>
              <h3 className="notification-group-title" id={`notifications-${period}`}>{copy.periods[period]}</h3>
              <div className="notification-items">
                {periodEvents.map((event) => {
                  const isRead = event.read;
                  const isUrgent = event.priority === "urgent";
                  const { title, description } = describe(event, messages, locale);
                  const at = Date.parse(event.occurredAt);
                  const time = timeLabel(at, now, locale);
                  const alarming = onAcknowledge !== undefined && isAlarming(event);

                  const item = (
                  <button
                    className={`notification-item ${isRead ? "read" : "unread"} ${isUrgent ? "urgent" : ""}`}
                    key={event.id}
                    type="button"
                    onClick={() => onOpen(event)}
                    aria-label={`${title}. ${description}. ${time}. ${copy.stateLabels[isRead ? "read" : "unread"]}${isUrgent ? ` — ${copy.urgentLabel}` : ""}${alarming ? ` — ${copy.alarm.label}` : ""}`}
                  >
                    <span className={`icon-tile ${isUrgent ? "tone-danger" : "tone-info"}`} aria-hidden="true">
                      <svg viewBox="0 0 24 24"><NotificationIcon category={event.category} /></svg>
                    </span>
                    <span className="notification-copy">
                      <strong>{title}</strong>
                      <small>{description}</small>
                    </span>
                    <time dateTime={event.occurredAt}>{time}</time>
                    <span className={`unread-dot ${isUrgent ? "urgent" : ""}`} aria-hidden="true" />
                  </button>
                  );
                  if (!alarming) return item;
                  return (
                    <div className="notification-alarm-row" key={event.id}>
                      {item}
                      <div className="notification-alarm-bar">
                        <span className="notification-alarm-label">{copy.alarm.label}</span>
                        <button type="button" className="btn compact secondary" onClick={() => onAcknowledge(event)} aria-label={`${copy.alarm.stop}: ${title}`}>{copy.alarm.stop}</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
    </div>
  );
}
