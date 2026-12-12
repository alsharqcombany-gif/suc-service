import type { NotificationCategory, NotificationPeriod, NotificationPriority } from "@/i18n/types";
import type { CardAlertKind, TaskAlertKind } from "./alerts";
import type { EscalationReason } from "@/features/monitor/escalation";

/**
 * Admin operational notifications (pure, no I/O). They cover what needs
 * action, derived from live data when the page loads (user decision,
 * 2026-12-06):
 *   - new messages in the reader's conversations,
 *   - open maintenance cards at the reader's stage of the late-card
 *     escalation (role-specific, see `alerts.ts`; user decision 2026-12-12),
 *   - support tickets open without any update for `STALE_TICKET_DAYS`
 *     (support desk only),
 *   - assigned tasks: started, completed, or late (see `alerts.ts`),
 *   - notifications addressed to the reader,
 *   - support tickets with activity the reader has not seen (new tickets and
 *     replies; for support: every ticket, as there is one support person).
 * Field-tracking movement and signal changes are not notifications; they are
 * on the live Trips page.
 */

/** An open ticket with no update for this many days needs attention. */
export const STALE_TICKET_DAYS = 4;
export const DAY_MS = 24 * 60 * 60_000;

type Base = Readonly<{ id: string; category: NotificationCategory; priority: NotificationPriority; occurredAt: string; read: boolean }>;

export type FeedItem =
  | (Base & Readonly<{ source: "message"; contactId: string; senderName: string; preview: string; unreadCount: number }>)
  | (Base & Readonly<{ source: "card"; cardId: string; number: number; title: string; vehicle: string | null; branch: string | null; alert: CardAlertKind; deadline: string | null; reason: EscalationReason | null }>)
  | (Base & Readonly<{ source: "task"; taskId: string; branchId: string; alert: TaskAlertKind; description: string; person: string | null; dueAt: string | null; mine: boolean }>)
  | (Base & Readonly<{ source: "support"; subject: string; idleDays: number }>)
  | (Base & Readonly<{ source: "direct"; title: string; body: string | null }>)
  | (Base & Readonly<{ source: "ticket"; ticketId: string; number: number; subject: string; requester: string; isNew: boolean }>);

export type Feed = Readonly<{ items: FeedItem[]; generatedAt: string }>;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

export type FeedRef =
  | Readonly<{ source: "message"; contactId: string }>
  | Readonly<{ source: "card" | "support"; id: string; key: string }>
  | Readonly<{ source: "direct"; id: string }>
  | Readonly<{ source: "ticket"; id: string }>
  | Readonly<{ source: "task"; id: string; key: string }>;

/**
 * Feed ids: "m:<contact>", "c:<card>:<stage start ms>", "s:<ticket>:<last activity ms>", "n:<notification>", "t:<support ticket>",
 * "a:<assigned task>:<s|c|l>:<event ms>" (started, completed, late).
 * A card's id carries the start of its escalation stage, so each new stage (or a new cycle after an update) is unread again;
 * a stalled support ticket's id carries its last activity for the same reason.
 */
export function parseFeedId(value: unknown): FeedRef | null {
  if (typeof value !== "string" || value.length > 120) return null;
  const lower = value.toLowerCase();
  let match = new RegExp(`^m:(${UUID})$`).exec(lower);
  if (match) return { source: "message", contactId: match[1] };
  match = new RegExp(`^([cs]):(${UUID}):([1-9][0-9]{0,15})$`).exec(lower);
  if (match && Number.isSafeInteger(Number(match[3]))) return { source: match[1] === "c" ? "card" : "support", id: match[2], key: lower };
  match = new RegExp(`^a:(${UUID}):[scl]:([1-9][0-9]{0,15})$`).exec(lower);
  if (match && Number.isSafeInteger(Number(match[2]))) return { source: "task", id: match[1], key: lower };
  match = new RegExp(`^t:(${UUID})$`).exec(lower);
  if (match) return { source: "ticket", id: match[1] };
  match = new RegExp(`^n:(${UUID})$`).exec(lower);
  return match ? { source: "direct", id: match[1] } : null;
}

export function staleItemId(kind: "c" | "s", id: string, lastActivity: number): string {
  return `${kind}:${id.toLowerCase()}:${lastActivity}`;
}

const TASK_ALERT_CODES: Record<TaskAlertKind, "s" | "c" | "l"> = { started: "s", completed: "c", late: "l" };

export function taskItemId(id: string, alert: TaskAlertKind, at: number): string {
  return `a:${id.toLowerCase()}:${TASK_ALERT_CODES[alert]}:${at}`;
}

/** Whole days since the last activity, or null while the ticket is not yet stalled. */
export function idleDays(lastActivity: number, now: number): number | null {
  const days = Math.floor((now - lastActivity) / DAY_MS);
  return days >= STALE_TICKET_DAYS ? days : null;
}

/** Short single-line preview of a message body. */
export function messagePreview(body: string, max = 140): string {
  const line = body.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

/** Days are counted in Saudi time (the service region), so the server and every browser group alike. */
export const FEED_TIME_ZONE = "Asia/Riyadh";

const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: FEED_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** Today, yesterday, or earlier, relative to `now`. */
export function feedPeriod(at: number, now: number): NotificationPeriod {
  const day = dayKey.format(at);
  if (day >= dayKey.format(now)) return "today";
  if (day === dayKey.format(now - DAY_MS)) return "yesterday";
  return "earlier";
}

/** Newest first; ties keep a stable order by id. */
export function sortFeed(items: readonly FeedItem[]): FeedItem[] {
  return [...items].sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || a.id.localeCompare(b.id));
}

/** Unread items of a feed: all, urgent, and maintenance card alerts (dashboard "open alerts"). */
export function feedSummary(items: readonly FeedItem[]): Readonly<{ unread: number; urgent: number; stalled: number }> {
  const unread = items.filter((item) => !item.read);
  return { unread: unread.length, urgent: unread.filter((item) => item.priority === "urgent").length, stalled: unread.filter((item) => item.source === "card").length };
}

/** What the sidebar badge and the alert sound need: unread counts and the unread item ids (urgent ones marked). */
export type FeedPulse = Readonly<{
  /** Unread notifications other than messages (the notifications badge). */
  unread: number;
  urgent: number;
  /** Unread messages, counted per message (the communications badge). */
  messages: number;
  /** Unread items, newest first: new ids play the alert sound. */
  items: ReadonlyArray<Readonly<{ id: string; urgent: boolean }>>;
}>;

/** Unread items only, newest first (a message id carries its time, so a new message in the same conversation is new). */
export function feedPulse(items: readonly FeedItem[], max = 50): FeedPulse {
  const unread = items.filter((item) => !item.read);
  const notifications = unread.filter((item) => item.source !== "message");
  return {
    unread: notifications.length,
    urgent: notifications.filter((item) => item.priority === "urgent").length,
    messages: unread.reduce((sum, item) => sum + (item.source === "message" ? item.unreadCount : 0), 0),
    items: unread.slice(0, max).map((item) => ({
      id: item.source === "message" ? `${item.id}#${item.occurredAt}` : item.id,
      urgent: item.priority === "urgent",
    })),
  };
}

export type AlertTone = "chime" | "urgent";

/**
 * Which alert sound a new pulse calls for, given the ids already heard in this
 * tab session (null: the session's first check), and the ids now heard. Only
 * ids not heard before sound; an urgent one wins. The first check sounds only
 * when urgent items are waiting, so a page change or a repeated check never
 * replays a sound for the same item.
 */
export function pulseTone(pulse: FeedPulse, seen: ReadonlySet<string> | null): { tone: AlertTone | null; seen: Set<string> } {
  const next = new Set(seen ?? []);
  for (const item of pulse.items) next.add(item.id);
  if (seen === null) return { tone: pulse.items.some((item) => item.urgent) ? "urgent" : null, seen: next };
  const fresh = pulse.items.filter((item) => !seen.has(item.id));
  return { tone: fresh.some((item) => item.urgent) ? "urgent" : fresh.length > 0 ? "chime" : null, seen: next };
}
