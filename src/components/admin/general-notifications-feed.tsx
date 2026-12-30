import { messageSummary } from "@/features/communications/text";
import type { ReactNode } from "react";
import { useContentText } from "@/components/i18n/content-text";
import type { ContentText } from "@/features/translation/model";
import { serviceNotice } from "@/features/vehicle-service/model";
import { FEED_TIME_ZONE, feedPeriod, isAlarming, isWelcome, messagePreview, TERMS_NOTICE, type FeedItem } from "@/features/notifications/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  messages: Messages;
  locale: Locale;
  /** Today's items; null: the feed is not available to this account (shows the empty state). */
  today: readonly FeedItem[] | null;
  /** Earlier items loaded so far (yesterday and before), newest first. */
  earlier: readonly FeedItem[];
  /** More Earlier items can be loaded: the section shows `earlierFooter` even while nothing in it matches. */
  earlierHasMore?: boolean;
  /** Under the Earlier section: its "Load more" button. */
  earlierFooter?: ReactNode;
  /** Server time of the feed; relative times are measured from it. */
  generatedAt: string;
  urgentOnly: boolean;
  /** Clicked: marks it read (and opens the conversation for a message). */
  onOpen: (item: FeedItem) => void;
  /** Marks an alarming urgent item read on its own (stops its repeating alarm). */
  onAcknowledge?: (item: FeedItem) => void;
}>;

/** Title and description in the reader's language; `translate` is the reader's `useContentText()`. */
export function describe(item: FeedItem, messages: Messages, locale: Locale, translate: ContentText): { title: string; description: string } {
  // The feed carries whole texts, which is how their translations are found; only what is shown is shortened.
  const tx = ((text) => { const shown = translate(text); return shown ? messagePreview(shown) : shown; }) as ContentText;
  const copy = messages.notificationsCenter;
  const number = new Intl.NumberFormat(locale);
  switch (item.source) {
    case "message":
      return {
        title: (item.unreadCount > 1 ? copy.messagesTitle.replace("{count}", number.format(item.unreadCount)) : copy.messageTitle).replace("{name}", item.senderName),
        description: item.attachment
          ? [item.attachment === "image" ? messages.communicationsPage.imageLabel : messages.communicationsPage.voiceLabel, tx(item.preview)].filter(Boolean).join(" · ")
          : messagePreview(messageSummary(translate(item.preview), messages.communicationsPage.locationLabel)),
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
          tx(item.reason),
          item.responsible && !item.mine ? feed.responsible.replace("{name}", item.responsible) : null,
          item.vehicle,
          tx(item.branch),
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
    case "hold": {
      const feed = messages.operations.feed;
      return {
        // A hold on an assigned task (2026-12-22) is a pause of that task, not room for a higher-priority one.
        title: item.state === "pending" ? (item.assignedTaskId ? feed.holdPendingTask : feed.holdPending).replace("{name}", item.worker)
          : item.state === "approved" ? (item.assignedTaskId ? feed.holdApprovedTask : feed.holdApproved) : feed.holdRejected,
        description: [tx(item.task), item.vehicle].filter(Boolean).join(" · "),
      };
    }
    case "appeal": {
      const feed = messages.appeals.feed;
      return {
        title: item.state === "open" ? feed.open.replace("{name}", item.worker) : feed[item.state],
        description: [tx(item.task), item.vehicle].filter(Boolean).join(" · "),
      };
    }
    case "task": {
      const feed = messages.operations.feed;
      if (item.alert === "offer") return { title: item.acceptBy ? feed.offer.replace("{time}", deadlineLabel(item.acceptBy, locale)) : copy.taskAssignedTitle, description: tx(item.description) };
      if (item.alert === "dueSoon") return { title: feed.dueSoon.replace("{time}", item.dueAt ? deadlineLabel(item.dueAt, locale) : "—"), description: tx(item.description) };
      if (item.alert === "startsSoon") return { title: (item.scheduled ? feed.scheduledSoon : feed.startsSoon).replace("{time}", item.startsAt ? deadlineLabel(item.startsAt, locale) : "—"), description: tx(item.description) };
      if (item.alert === "autoClosed") return { title: item.mine ? feed.autoClosedMine : feed.autoClosed.replace("{name}", item.person ?? "—"), description: tx(item.description) };
      if (item.alert === "missed") return { title: feed.missed, description: [item.starLost ? feed.missedStar : null, tx(item.description)].filter(Boolean).join(" · ") };
      const due = item.dueAt ? deadlineLabel(item.dueAt, locale) : "—";
      const key = item.alert === "late" && item.mine ? "lateMine" : item.alert;
      return {
        title: copy.taskAlerts[key].replace("{name}", item.person ?? "—").replace("{deadline}", due),
        description: [tx(item.description), item.alert !== "late" && item.dueAt ? copy.taskDue.replace("{deadline}", due) : null].filter(Boolean).join(" · "),
      };
    }
    case "support":
      return { title: copy.staleSupportTitle.replace("{days}", number.format(item.idleDays)), description: tx(item.subject) };
    case "direct":
      // Written by an Admin (2026-12-27): shown as typed and in full, there is no other page to read it on.
      if (item.category === "announcement") return { title: translate(item.title), description: translate(item.body) ?? "" };
      // A task notification stores only the task's text: say what it is, the text below.
      if (item.entityType === "assigned_task") return { title: copy.taskAssignedTitle, description: [tx(item.title), tx(item.body)].filter(Boolean).join(" · ") };
      // A fault report (2026-12-22) stores the plate as its title and the Worker's reason as its body.
      if (item.entityType === "vehicle_fault") return { title: messages.faults.feed[item.priority === "urgent" ? "critical" : "normal"].replace("{plate}", item.title), description: tx(item.body) ?? messages.faults.report.voice };
      // Periodic service reminders (2026-12-29): keys, with the plate and the kilometres.
      const service = serviceNotice(item.title, item.body);
      if (service) return { title: messages.vehicleService.feed[service.kind].replace("{plate}", () => service.plate), description: messages.vehicleService.feed[service.kind === "due" ? "dueHint" : "soonHint"].replace("{km}", number.format(service.km)) };
      if (item.entityType === "wallet_entry") return describeWallet(item.title, item.body, messages, locale) ?? { title: item.title, description: "" };
      if (isWelcome(item)) return { title: copy.welcome.title.replace("{name}", () => nameIn(item.body)), description: copy.welcome.hint };
      if (item.title === TERMS_NOTICE) return { title: messages.terms.notice.title, description: messages.terms.notice.text };
      // Password recovery (2026-12-24): keys, like the bank account's.
      if (item.title === "recovery:own") return { title: copy.recovery.own, description: copy.recovery.ownHint };
      if (item.title === "recovery:asked") return { title: copy.recovery.asked, description: copy.recovery.askedHint };
      if (item.title === "recovery:request" || item.title === "recovery:confirm") return { title: copy.recovery.request.replace("{name}", nameIn(item.body)), description: copy.recovery.requestHint };
      if (item.title === "recovery:done") return { title: copy.recovery.done.replace("{name}", nameIn(item.body)), description: copy.recovery.doneHint };
      return { title: tx(item.title), description: tx(item.body) ?? "" };
    case "trip": {
      const trip = copy.tripStarted;
      const plate = item.vehicle ?? "—";
      return {
        title: item.long ? messages.operations.feed.tripLong.replace("{plate}", plate) : (item.vehicleState ? trip.track : trip.title).replace("{plate}", plate),
        description: [
          item.long ? messages.operations.feed.tripLongHint : null,
          item.vehicleState === "maintenance" ? trip.maintenance : item.vehicleState === "flagged" ? trip.flagged : null,
          item.driver ? trip.driver.replace("{name}", item.driver) : null,
          item.destination ? trip.destination.replace("{place}", tx(item.destination)) : null,
          tx(item.branch),
        ].filter(Boolean).join(" · "),
      };
    }
    case "ticket":
      return {
        title: (item.isNew ? copy.ticketNewTitle : copy.ticketActivityTitle).replace("{number}", `#${number.format(item.number)}`),
        description: [tx(item.subject), item.requester].filter(Boolean).join(" · "),
      };
  }
}

/**
 * A supervisor bank account notification (2026-12-22): the title is a key (`wallet:in|out|reversed`) and the
 * body its figures, written here in the reader's language. null: an unknown shape (shown as stored).
 */
function describeWallet(title: string, body: string | null, messages: Messages, locale: Locale): { title: string; description: string } | null {
  const kind = title.startsWith("wallet:") ? title.slice(7) : null;
  if (kind !== "in" && kind !== "out" && kind !== "reversed") return null;
  let data: { amount?: unknown; name?: unknown; number?: unknown } = {};
  try { data = body ? JSON.parse(body) as typeof data : {}; } catch { return null; }
  const amount = new Intl.NumberFormat(locale, { style: "currency", currency: "SAR", maximumFractionDigits: 2 }).format(Number(data.amount ?? 0));
  const copy = messages.wallet.notifications;
  const text = copy[kind].replace("{amount}", amount).replace("{name}", typeof data.name === "string" ? data.name : "—").replace("{code}", `SA-${Number(data.number ?? 0)}`);
  return { title: text, description: kind === "out" ? copy.outHint : `SA-${Number(data.number ?? 0)}` };
}

/** The person's name in a notification's body (`{"name": …}`). */
function nameIn(body: string | null): string {
  try {
    const name: unknown = body ? (JSON.parse(body) as { name?: unknown }).name : null;
    return typeof name === "string" && name ? name : "—";
  } catch { return "—"; }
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

/** A card's time (2026-12-17): the clock time today, "yesterday", otherwise the date (Saudi time). */
export function cardTimeLabel(at: number, now: number, locale: Locale): string {
  const period = feedPeriod(at, now);
  if (period === "today") return new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: FEED_TIME_ZONE }).format(at);
  return timeLabel(at, now, locale);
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
    case "finance":
      return <><path d="M3 10 12 4l9 6" /><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18" /></>;
    case "announcement":
      return <><path d="M4 10v4h3l9 4V6l-9 4H4Z" /><path d="M7 14v5h3v-4M19 9.5a4 4 0 0 1 0 5" /></>;
  }
  return null;
}

export function GeneralNotificationsFeed({ messages, locale, today, earlier, earlierHasMore = false, earlierFooter, generatedAt, urgentOnly, onOpen, onAcknowledge }: Props) {
  const copy = messages.notificationsCenter;
  const tx = useContentText();
  const now = Date.parse(generatedAt);
  if (today === null) return <div className="empty-state centered"><strong>{messages.dashboard.noDataTitle}</strong><p>{messages.dashboard.noDataDescription}</p></div>;
  const shown = (items: readonly FeedItem[]) => items.filter((item) => !urgentOnly || item.priority === "urgent");
  const todayEvents = shown(today);
  const earlierEvents = shown(earlier);
  if (todayEvents.length === 0 && earlierEvents.length === 0 && !earlierHasMore) {
    return <div className="empty-state centered"><strong>{copy.emptyTitle}</strong><p>{copy.emptyDescription}</p></div>;
  }

  const card = (event: FeedItem) => {
    const isRead = event.read;
    const isUrgent = event.priority === "urgent";
    const { title, description } = describe(event, messages, locale, tx);
    const time = cardTimeLabel(Date.parse(event.occurredAt), now, locale);
    const alarming = onAcknowledge !== undefined && isAlarming(event);

    const item = (
      <button
        className={`notification-item ${event.category === "announcement" ? "announcement" : ""} ${isRead ? "read" : "unread"} ${isUrgent ? "urgent" : ""}`}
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
  };

  // Two sections (user request 2026-12-17): all of today, then yesterday and before loaded page by page;
  // each card carries its own time or date.
  return (
    <div className="notification-feed">
      {todayEvents.length > 0 ? (
        <section className="notification-group" aria-labelledby="notifications-today">
          <h3 className="notification-group-title" id="notifications-today">{copy.periods.today}</h3>
          <div className="notification-items">{todayEvents.map(card)}</div>
        </section>
      ) : null}
      {earlierEvents.length > 0 || earlierHasMore ? (
        <section className="notification-group" aria-labelledby="notifications-earlier">
          <h3 className="notification-group-title" id="notifications-earlier">{copy.periods.earlier}</h3>
          <div className="notification-items" id="notifications-earlier-items">{earlierEvents.map(card)}</div>
          {earlierFooter}
        </section>
      ) : null}
    </div>
  );
}
