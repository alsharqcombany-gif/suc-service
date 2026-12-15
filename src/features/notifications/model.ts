import type { NotificationCategory, NotificationPeriod, NotificationPriority } from "@/i18n/types";
import type { TaskAlertKind } from "./alerts";
import type { DelayKind, DelayLevel, DelayType, ExtensionStatus } from "@/features/delays/model";

/**
 * Admin operational notifications (pure, no I/O). They cover what needs
 * action, derived from live data when the page loads (user decision,
 * 2026-12-06):
 *   - new messages in the reader's conversations,
 *   - open delays at the reader's level (user decision 2026-12-13: the
 *     responsible person from L1, Follow-up from L2, Admin at L3; see
 *     `features/delays/model.ts`), one item per level reached,
 *   - extension requests: pending ones for Follow-up (and the Admin once
 *     overdue for a decision), decisions for the person who asked,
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

type Base = Readonly<{
  id: string; category: NotificationCategory; priority: NotificationPriority; occurredAt: string; read: boolean;
  /**
   * Acknowledged: opened or marked read on its own (not just shown when the
   * Notifications page opened). An urgent item keeps its alarm until then
   * (user decision 2026-12-15). Absent counts as not acknowledged.
   */
  acked?: boolean;
}>;

export type FeedItem =
  | (Base & Readonly<{
    source: "message"; contactId: string; senderName: string; preview: string; unreadCount: number;
    /** Unread messages newer than the reader's Messages counter mark (what the red badge counts). */
    unseenCount?: number;
  }>)
  | (Base & Readonly<{
    source: "delay"; delayId: string; kind: DelayKind; type: DelayType; level: DelayLevel; paused: boolean; cardId: string | null; number: number | null;
    tripId: string | null; vehicle: string | null; branch: string | null; reason: string | null; responsible: string | null; mine: boolean;
  }>)
  | (Base & Readonly<{ source: "extension"; requestId: string; cardId: string; number: number | null; vehicle: string | null; state: ExtensionStatus; requestedDueAt: string; requester: string; mine: boolean }>)
  | (Base & Readonly<{ source: "task"; taskId: string; branchId: string; alert: TaskAlertKind; description: string; person: string | null; dueAt: string | null; mine: boolean }>)
  | (Base & Readonly<{ source: "support"; subject: string; idleDays: number }>)
  | (Base & Readonly<{ source: "direct"; title: string; body: string | null; /** What it is about (for example "maintenance_card"), and its id; null for general notices. */ entityType?: string | null; entityId?: string | null }>)
  | (Base & Readonly<{ source: "ticket"; ticketId: string; number: number; subject: string; requester: string; isNew: boolean }>);

export type Feed = Readonly<{ items: FeedItem[]; generatedAt: string }>;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

export type FeedRef =
  | Readonly<{ source: "message"; contactId: string }>
  | Readonly<{ source: "support"; id: string; key: string }>
  | Readonly<{ source: "delay" | "extension"; id: string; key: string }>
  | Readonly<{ source: "direct"; id: string }>
  | Readonly<{ source: "ticket"; id: string }>
  | Readonly<{ source: "task"; id: string; key: string }>;

/**
 * Feed ids: "m:<contact>", "d:<delay>:<level>", "x:<extension request>:<p|a|r>", "s:<ticket>:<last activity ms>",
 * "n:<notification>", "t:<support ticket>", "a:<assigned task>:<s|c|l>:<event ms>" (started, completed, late).
 * A delay's id carries its level, so each escalation is unread again; an extension request's id carries its state
 * (pending, approved, rejected); a stalled support ticket's id carries its last activity.
 */
export function parseFeedId(value: unknown): FeedRef | null {
  if (typeof value !== "string" || value.length > 120) return null;
  const lower = value.toLowerCase();
  let match = new RegExp(`^m:(${UUID})$`).exec(lower);
  if (match) return { source: "message", contactId: match[1] };
  match = new RegExp(`^s:(${UUID}):([1-9][0-9]{0,15})$`).exec(lower);
  if (match && Number.isSafeInteger(Number(match[2]))) return { source: "support", id: match[1], key: lower };
  match = new RegExp(`^d:(${UUID}):[123]$`).exec(lower);
  if (match) return { source: "delay", id: match[1], key: lower };
  match = new RegExp(`^x:(${UUID}):[par]$`).exec(lower);
  if (match) return { source: "extension", id: match[1], key: lower };
  match = new RegExp(`^a:(${UUID}):[scl]:([1-9][0-9]{0,15})$`).exec(lower);
  if (match && Number.isSafeInteger(Number(match[2]))) return { source: "task", id: match[1], key: lower };
  match = new RegExp(`^t:(${UUID})$`).exec(lower);
  if (match) return { source: "ticket", id: match[1] };
  match = new RegExp(`^n:(${UUID})$`).exec(lower);
  return match ? { source: "direct", id: match[1] } : null;
}

export function staleItemId(kind: "s", id: string, lastActivity: number): string {
  return `${kind}:${id.toLowerCase()}:${lastActivity}`;
}

export function delayItemId(id: string, level: DelayLevel): string {
  return `d:${id.toLowerCase()}:${level}`;
}

const EXTENSION_CODES: Record<ExtensionStatus, "p" | "a" | "r"> = { pending: "p", approved: "a", rejected: "r" };

export function extensionItemId(id: string, state: ExtensionStatus): string {
  return `x:${id.toLowerCase()}:${EXTENSION_CODES[state]}`;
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

/** Unread items of a feed: all, urgent, and delays (dashboard "open alerts"). */
export function feedSummary(items: readonly FeedItem[]): Readonly<{ unread: number; urgent: number; stalled: number }> {
  const unread = items.filter((item) => !item.read);
  return { unread: unread.length, urgent: unread.filter((item) => item.priority === "urgent").length, stalled: unread.filter((item) => item.source === "delay").length };
}

/** What the sidebar badge and the alert sound need: unread counts and the unread item ids (urgent ones marked). */
export type FeedPulse = Readonly<{
  /** Unread notifications other than messages and support tickets (the notifications badge). */
  unread: number;
  urgent: number;
  /** Unread messages newer than the counter mark, counted per message (the communications badge). */
  messages: number;
  /** Unread items, newest first: new ids play the alert sound. */
  items: ReadonlyArray<Readonly<{ id: string; urgent: boolean }>>;
  /** Urgent items not yet acknowledged, read or not: the urgent tone repeats while any remain. */
  alarm: ReadonlyArray<string>;
}>;

/** An urgent item that still sounds: not yet opened or marked read on its own. */
export function isAlarming(item: FeedItem): boolean {
  return item.priority === "urgent" && item.acked !== true && item.source !== "message" && item.source !== "ticket";
}

/** An item's id in the pulse: a message id carries its time, so a new message in the same conversation is new. */
export function pulseItemId(item: FeedItem): string {
  return item.source === "message" ? `${item.id}#${item.occurredAt}` : item.id;
}

/** Unread items only, newest first. */
export function feedPulse(items: readonly FeedItem[], max = 50): FeedPulse {
  const unread = items.filter((item) => !item.read);
  // Messages and support tickets have their own badges (Communications, Support) and are read where they
  // open; leaving them out lets opening the Notifications page clear this badge (v3 brief §6).
  const notifications = unread.filter((item) => item.source !== "message" && item.source !== "ticket");
  return {
    unread: notifications.length,
    urgent: notifications.filter((item) => item.priority === "urgent").length,
    messages: unread.reduce((sum, item) => sum + (item.source === "message" ? item.unseenCount ?? item.unreadCount : 0), 0),
    items: unread.slice(0, max).map((item) => ({
      id: pulseItemId(item),
      urgent: item.priority === "urgent",
    })),
    alarm: items.filter(isAlarming).slice(0, max).map((item) => item.id),
  };
}

export type AlertTone = "chime" | "urgent";

/** The urgent tone repeats this often while an urgent item is not acknowledged. */
export const URGENT_REPEAT_MS = 15_000;

/**
 * Whether the repeating urgent tone is due now: something alarms, sound is on,
 * and no tab of this browser played it within the repeat interval (one loop
 * across tabs, never overlapping).
 */
export function urgentRepeatDue(alarm: number, muted: boolean, lastPlayedAt: number | null, now: number): boolean {
  if (alarm === 0 || muted) return false;
  return lastPlayedAt === null || now - lastPlayedAt >= URGENT_REPEAT_MS - 500 || lastPlayedAt > now;
}

export type PulseArrival = Readonly<{ id: string; urgent: boolean }>;

/**
 * Which alert a new pulse calls for, given the ids already heard in this tab
 * session (null: the session's first check), and the ids now heard. Only ids
 * not heard before alert; an urgent one wins the sound. The first check alerts
 * only for urgent items waiting, so a page change or a repeated check never
 * repeats an alert for the same item. `fresh`: the items to show as pop-ups
 * (user request 2026-12-14), newest first.
 */
export function pulseTone(pulse: FeedPulse, seen: ReadonlySet<string> | null): { tone: AlertTone | null; seen: Set<string>; fresh: PulseArrival[] } {
  const next = new Set(seen ?? []);
  for (const item of pulse.items) next.add(item.id);
  const fresh = seen === null ? pulse.items.filter((item) => item.urgent) : pulse.items.filter((item) => !seen.has(item.id));
  return { tone: fresh.some((item) => item.urgent) ? "urgent" : fresh.length > 0 ? "chime" : null, seen: next, fresh: [...fresh] };
}
