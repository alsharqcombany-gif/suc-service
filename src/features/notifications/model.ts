import type { NotificationCategory, NotificationPeriod, NotificationPriority } from "@/i18n/types";

/**
 * Admin operational notifications (pure, no I/O). They cover what needs
 * action, derived from live data when the page loads (user decision,
 * 2026-12-06):
 *   - new messages in the reader's conversations,
 *   - tickets (maintenance cards, support tickets) open without any update
 *     for `STALE_TICKET_DAYS`,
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
  | (Base & Readonly<{ source: "card"; title: string; vehicle: string | null; branch: string | null; idleDays: number }>)
  | (Base & Readonly<{ source: "support"; subject: string; idleDays: number }>)
  | (Base & Readonly<{ source: "direct"; title: string; body: string | null }>)
  | (Base & Readonly<{ source: "ticket"; ticketId: string; number: number; subject: string; requester: string; isNew: boolean }>);

export type Feed = Readonly<{ items: FeedItem[]; generatedAt: string }>;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

export type FeedRef =
  | Readonly<{ source: "message"; contactId: string }>
  | Readonly<{ source: "card" | "support"; id: string; key: string }>
  | Readonly<{ source: "direct"; id: string }>
  | Readonly<{ source: "ticket"; id: string }>;

/**
 * Feed ids: "m:<contact>", "c:<card>:<last activity ms>", "s:<ticket>:<last activity ms>", "n:<notification>", "t:<support ticket>".
 * A stalled ticket's id carries its last activity, so it is unread again if it stalls again after an update.
 */
export function parseFeedId(value: unknown): FeedRef | null {
  if (typeof value !== "string" || value.length > 120) return null;
  const lower = value.toLowerCase();
  let match = new RegExp(`^m:(${UUID})$`).exec(lower);
  if (match) return { source: "message", contactId: match[1] };
  match = new RegExp(`^([cs]):(${UUID}):([1-9][0-9]{0,15})$`).exec(lower);
  if (match && Number.isSafeInteger(Number(match[3]))) return { source: match[1] === "c" ? "card" : "support", id: match[2], key: lower };
  match = new RegExp(`^t:(${UUID})$`).exec(lower);
  if (match) return { source: "ticket", id: match[1] };
  match = new RegExp(`^n:(${UUID})$`).exec(lower);
  return match ? { source: "direct", id: match[1] } : null;
}

export function staleItemId(kind: "c" | "s", id: string, lastActivity: number): string {
  return `${kind}:${id.toLowerCase()}:${lastActivity}`;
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

/** Unread items of a feed: all, urgent, and stalled maintenance cards (dashboard "open alerts"). */
export function feedSummary(items: readonly FeedItem[]): Readonly<{ unread: number; urgent: number; stalled: number }> {
  const unread = items.filter((item) => !item.read);
  return { unread: unread.length, urgent: unread.filter((item) => item.priority === "urgent").length, stalled: unread.filter((item) => item.source === "card").length };
}
