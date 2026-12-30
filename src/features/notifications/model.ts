import type { LiveArea, LiveSignal } from "../live/model";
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
 *   - assigned tasks: started, completed, late, offered, or not accepted in time (see `alerts.ts`),
 *   - requests for a further hold on a Worker's task, and their decisions (2026-12-20),
 *   - for Follow-up: trips that started, and trips open for more than 3 hours,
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
   * Acknowledged: the reader pressed "Acknowledge" on a critical item's alarm (user decision
   * 2026-12-17). Separate from read: reading, opening the item or the page, or dismissing its
   * pop-up never acknowledges, and acknowledging never resolves the incident. Absent counts as
   * not acknowledged.
   */
  acked?: boolean;
}>;

export type FeedItem =
  | (Base & Readonly<{ source: "message"; contactId: string; senderName: string; preview: string; unreadCount: number; /** The latest message is an image or voice recording (its text may be empty). */ attachment?: "image" | "voice" }>)
  | (Base & Readonly<{
    source: "delay"; delayId: string; kind: DelayKind; type: DelayType; level: DelayLevel; paused: boolean; cardId: string | null; number: number | null;
    tripId: string | null; vehicle: string | null; branch: string | null; reason: string | null; responsible: string | null; mine: boolean;
    /** The responsible account (a road incident's: the traveler, whose tracking page it opens). Optional for items kept from before 2026-12-17. */
    responsibleId?: string | null;
  }>)
  | (Base & Readonly<{ source: "extension"; requestId: string; cardId: string; number: number | null; vehicle: string | null; state: ExtensionStatus; requestedDueAt: string; requester: string; mine: boolean }>)
  | (Base & Readonly<{
    source: "task"; taskId: string; branchId: string; alert: TaskAlertKind; description: string; person: string | null; dueAt: string | null; mine: boolean;
    /** A driver task set from a maintenance card (its supervisor follows it there). Optional for items kept from before 2026-12-17. */
    cardId?: string | null;
    /** Alert "offer": accept before this time; null once accepted. */
    acceptBy?: string | null;
    /** Alert "missed": a star was taken off the reader's evaluation. */
    starLost?: boolean;
    /** Alert "startsSoon": when the task starts; `scheduled`: at the start time the Admin set, else with the person's shift. */
    startsAt?: string | null;
    scheduled?: boolean;
  }>)
  | (Base & Readonly<{
    /** A Worker's request for a further 15-minute hold (2026-12-20): pending for whoever decides it, the decision for the Worker. */
    /** A Worker's own task (`reportId`) or, since 2026-12-22, an assigned task (`assignedTaskId`). */
    source: "hold"; holdId: string; reportId: string | null; assignedTaskId?: string | null; state: "pending" | "approved" | "rejected"; worker: string; task: string | null; vehicle: string | null; mine: boolean;
  }>)
  | (Base & Readonly<{
    /** An appeal against a poor evaluation (2026-12-22): open for the Admin, its decision for the credited Workers. */
    source: "appeal"; appealId: string; reportId: string; state: "open" | "kept" | "modified" | "reopened"; worker: string; task: string | null; vehicle: string | null; mine: boolean;
  }>)
  | (Base & Readonly<{ source: "support"; subject: string; idleDays: number }>)
  | (Base & Readonly<{ source: "direct"; title: string; body: string | null; /** What it is about (for example "maintenance_card"), and its id; null for general notices. */ entityType?: string | null; entityId?: string | null }>)
  | (Base & Readonly<{ source: "ticket"; ticketId: string; number: number; subject: string; requester: string; isNew: boolean }>)
  | (Base & Readonly<{
    /** A trip that started (user decision 2026-12-17): urgent for the monitoring department. */
    source: "trip"; tripId: string; vehicle: string | null; driver: string | null; branch: string | null; destination: string | null;
    /** The traveling account (its tracking page), and whether the trip has ended (then its history opens on that trip). */
    driverId?: string | null; ended?: boolean;
    /** Open for more than 3 hours (2026-12-20): Follow-up reviews and may close it. Absent: the trip started. */
    long?: boolean;
    /** What makes it worth tracking: the vehicle is under maintenance or flagged "needs follow-up". */
    vehicleState: "maintenance" | "flagged" | null;
  }>);

export type Feed = Readonly<{ items: FeedItem[]; generatedAt: string }>;

/**
 * The Notifications page (2026-12-17): every item from today, and one page of the Earlier
 * section (null when not asked for). `todayStart`: where today began (ms), so the browser
 * notices the day change.
 */
export type FeedParts = Readonly<{
  today: FeedItem[];
  earlier: Readonly<{ items: FeedItem[]; hasMore: boolean }> | null;
  generatedAt: string;
  todayStart: number;
}>;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

export type FeedRef =
  | Readonly<{ source: "message"; contactId: string }>
  | Readonly<{ source: "support"; id: string; key: string }>
  | Readonly<{ source: "delay" | "extension" | "hold" | "appeal"; id: string; key: string }>
  | Readonly<{ source: "direct"; id: string }>
  | Readonly<{ source: "ticket"; id: string }>
  | Readonly<{ source: "task"; id: string; key: string }>
  | Readonly<{ source: "trip"; id: string; key: string }>;

/**
 * Feed ids: "m:<contact>", "d:<delay>:<level>", "x:<extension request>:<p|a|r>", "s:<ticket>:<last activity ms>",
 * "n:<notification>", "t:<support ticket>", "a:<assigned task>:<s|c|l|o|m|u|w|x>:<event ms>" (started, completed, late, offered, missed, due soon, starts soon, closed by itself),
 * "r:<trip>" (trip started), "r:<trip>:l" (open for more than 3 hours), "h:<hold request>:<p|a|r>",
 * "p:<appeal>:<o|k|m|r>" (open, kept, modified, reopened).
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
  match = new RegExp(`^h:(${UUID}):[par]$`).exec(lower);
  if (match) return { source: "hold", id: match[1], key: lower };
  match = new RegExp(`^p:(${UUID}):[okmr]$`).exec(lower);
  if (match) return { source: "appeal", id: match[1], key: lower };
  match = new RegExp(`^a:(${UUID}):[sclomuwx]:([1-9][0-9]{0,15})$`).exec(lower);
  if (match && Number.isSafeInteger(Number(match[2]))) return { source: "task", id: match[1], key: lower };
  match = new RegExp(`^r:(${UUID})(?::l)?$`).exec(lower);
  if (match) return { source: "trip", id: match[1], key: lower };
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

export function holdItemId(id: string, state: ExtensionStatus): string {
  return `h:${id.toLowerCase()}:${EXTENSION_CODES[state]}`;
}

const APPEAL_CODES: Record<"open" | "kept" | "modified" | "reopened", "o" | "k" | "m" | "r"> = { open: "o", kept: "k", modified: "m", reopened: "r" };

export function appealItemId(id: string, state: keyof typeof APPEAL_CODES): string {
  return `p:${id.toLowerCase()}:${APPEAL_CODES[state]}`;
}

export function tripItemId(id: string, long = false): string {
  return `r:${id.toLowerCase()}${long ? ":l" : ""}`;
}

const TASK_ALERT_CODES: Record<TaskAlertKind, "s" | "c" | "l" | "o" | "m" | "u" | "w" | "x"> = { started: "s", completed: "c", late: "l", offer: "o", missed: "m", dueSoon: "u", startsSoon: "w", autoClosed: "x" };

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

/** Start of the Saudi day containing `now` (Riyadh is UTC+3 all year: no daylight saving). */
export function feedDayStart(now: number): number {
  return Date.parse(`${dayKey.format(now)}T00:00:00+03:00`);
}

/** Newest first; ties keep a stable order by id. */
export function sortFeed(items: readonly FeedItem[]): FeedItem[] {
  return [...items].sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || a.id.localeCompare(b.id));
}

/**
 * A place in the feed's order (`sortFeed`), for reading the Earlier section page by page
 * (2026-12-17): the next page holds what comes after it. `id` null: everything strictly
 * older than `at` (the first page, which starts where today starts).
 */
export type FeedCursor = Readonly<{ at: number; id: string | null }>;

/** Earlier notifications per page. */
export const EARLIER_PAGE_SIZE = 10;

/** The cursor after this item. */
export function cursorAfter(item: FeedItem): FeedCursor {
  return { at: Date.parse(item.occurredAt), id: item.id };
}

/** Whether `item` comes after the cursor in `sortFeed` order. */
export function isAfterCursor(item: FeedItem, cursor: FeedCursor): boolean {
  const at = Date.parse(item.occurredAt);
  return at < cursor.at || (at === cursor.at && cursor.id !== null && item.id.localeCompare(cursor.id) > 0);
}

/** A cursor sent by the browser, or null when it is not one. */
export function parseFeedCursor(value: unknown): FeedCursor | null {
  if (typeof value !== "object" || value === null) return null;
  const { at, id } = value as { at?: unknown; id?: unknown };
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at <= 0) return null;
  if (id === null) return { at, id: null };
  return parseFeedId(id) ? { at, id: id as string } : null;
}

/**
 * One page of the Earlier section from the candidates after the cursor. `truncatedAt`: the
 * stored notifications were read up to a row limit and the oldest one read is from this
 * millisecond, so others from that millisecond or older may exist unread: the page stops
 * before it (unless nothing else is left), and there is more to load.
 */
export function feedPage(candidates: readonly FeedItem[], limit: number, truncatedAt: number | null): Readonly<{ items: FeedItem[]; hasMore: boolean }> {
  const sorted = sortFeed(candidates);
  const safe = truncatedAt === null ? sorted : sorted.filter((item) => Date.parse(item.occurredAt) > truncatedAt);
  const usable = safe.length > 0 ? safe : sorted;
  return { items: usable.slice(0, limit), hasMore: usable.length > limit || truncatedAt !== null };
}

/** Unread items of a feed: all, urgent, and delays (dashboard "open alerts"). */
export function feedSummary(items: readonly FeedItem[]): Readonly<{ unread: number; urgent: number; stalled: number }> {
  const unread = items.filter((item) => !item.read);
  return { unread: unread.length, urgent: unread.filter((item) => item.priority === "urgent").length, stalled: unread.filter((item) => item.source === "delay").length };
}

/**
 * Critical (user decision 2026-12-17): level-3 delays and road incidents, the urgent delays that
 * need immediate action. Their alarm repeats until acknowledged; their pop-up stays until
 * acknowledged or closed. Every other urgent item is "urgent" only.
 */
export function isCritical(item: FeedItem): boolean {
  if (item.priority !== "urgent") return false;
  // A fault report in a critical category (2026-12-22): stored urgent, addressed to the vehicle's supervisor.
  if (item.source === "direct") return item.entityType === "vehicle_fault" || item.title === TERMS_NOTICE;
  return item.source === "delay" && (item.level === 3 || item.kind === "road");
}

/**
 * The welcome a new account finds at its first sign-in (user request 2026-12-27): stored once, when the
 * registration is approved. A key, written in the reader's language where shown; the body holds the name.
 */
export const WELCOME_TITLE = "welcome:new";

/** The terms must be agreed to (2026-12-30): left by `terms_notify()`, done by the agreement itself. A key; the body holds the version. */
export const TERMS_NOTICE = "terms:required";

export function isWelcome(item: FeedItem): boolean {
  return item.source === "direct" && item.title === WELCOME_TITLE;
}

/** How a pop-up behaves: the stored priority (normal, urgent), and critical items apart (user decision 2026-12-17). */
export type PopupLevel = "normal" | "urgent" | "critical";

/** How long a pop-up stays when left alone (its sound stops with it); null: until acknowledged or closed. */
export const POPUP_MS: Readonly<Record<PopupLevel, number | null>> = { normal: 7_000, urgent: 15_000, critical: null };

export function popupLevel(item: Pick<PulseArrival, "urgent" | "critical">): PopupLevel {
  return item.critical ? "critical" : item.urgent ? "urgent" : "normal";
}

/**
 * The items a view marks read because they are displayed (user decision 2026-12-17): unread
 * notifications only, never messages or support tickets (read where they open). `skipCritical`:
 * the header bell leaves critical items to be read on the Notifications page or by opening them.
 */
export function readOnView(items: readonly FeedItem[], options: Readonly<{ skipCritical?: boolean }> = {}): string[] {
  return items
    .filter((item) => !item.read && item.source !== "message" && item.source !== "ticket" && !(options.skipCritical && isCritical(item)))
    .map((item) => item.id);
}

/** What the sidebar badge and the alert sound need: unread counts and the unread item ids (urgent and critical ones marked). */
export type FeedPulse = Readonly<{
  /** Unread notifications other than messages and support tickets (the notifications badge). */
  unread: number;
  urgent: number;
  /**
   * Conversations with unread incoming messages (the Messages badge; user decision 2026-12-17). It goes
   * down only when a conversation is opened; opening the Notifications or Messages page changes nothing.
   */
  messages: number;
  /** Unread items, newest first: new ids play the alert sound. */
  items: ReadonlyArray<PulseArrival>;
  /** Critical items not yet acknowledged, read or not: the alarm repeats, and their pop-ups stay, while any remain. */
  alarm: ReadonlyArray<string>;
  /** Unread and urgent items per source, so one source can be read again alone (`mergePulse`). */
  sources: Readonly<Partial<Record<FeedSource, Readonly<{ unread: number; urgent: number }>>>>;
}>;

export type FeedSource = FeedItem["source"];
export const FEED_SOURCES = ["message", "delay", "extension", "task", "hold", "appeal", "support", "direct", "ticket", "trip"] as const satisfies readonly FeedSource[];

/** The first letter of an item's id names its source (see `parseFeedId`). */
const SOURCE_LETTER: Readonly<Record<FeedSource, string>> = { message: "m", delay: "d", extension: "x", task: "a", hold: "h", appeal: "p", support: "s", direct: "n", ticket: "t", trip: "r" };

const PULSE_MAX = 50;

/** A critical item whose alarm still sounds: not yet acknowledged (reading it does not count). */
export function isAlarming(item: FeedItem): boolean {
  return isCritical(item) && item.acked !== true;
}

/** An item's id in the pulse: a message id carries its time, so a new message in the same conversation is new. */
export function pulseItemId(item: FeedItem): string {
  return item.source === "message" ? `${item.id}#${item.occurredAt}` : item.id;
}

/** Unread items only, newest first. */
export function feedPulse(items: readonly FeedItem[], max = PULSE_MAX): FeedPulse {
  const unread = items.filter((item) => !item.read);
  // Messages and support tickets have their own badges (Communications, Support) and are read where they
  // open; leaving them out lets opening the Notifications page clear this badge (v3 brief §6).
  const notifications = unread.filter((item) => item.source !== "message" && item.source !== "ticket");
  return {
    unread: notifications.length,
    urgent: notifications.filter((item) => item.priority === "urgent").length,
    messages: unread.filter((item) => item.source === "message").length,
    items: unread.slice(0, max).map((item) => ({
      id: pulseItemId(item),
      urgent: item.priority === "urgent",
      critical: isCritical(item),
      at: Date.parse(item.occurredAt),
      ...(isWelcome(item) ? { welcome: true } : {}),
    })),
    alarm: items.filter(isAlarming).slice(0, max).map((item) => item.id),
    sources: Object.fromEntries([...new Set(unread.map((item) => item.source))].map((source) => {
      const own = unread.filter((item) => item.source === source);
      return [source, { unread: own.length, urgent: own.filter((item) => item.priority === "urgent").length }];
    })),
  };
}

/** `previous` with the given sources replaced by what `next` (a pulse of those sources only) says. */
export function mergePulse(previous: FeedPulse, next: FeedPulse, replaced: readonly FeedSource[]): FeedPulse {
  const letters = new Set(replaced.map((source) => SOURCE_LETTER[source]));
  const kept = (id: string) => !letters.has(id.charAt(0));
  const sources: Partial<Record<FeedSource, Readonly<{ unread: number; urgent: number }>>> = { ...previous.sources };
  for (const source of replaced) {
    const count = next.sources[source];
    if (count) sources[source] = count; else delete sources[source];
  }
  const notifications = FEED_SOURCES.filter((source) => source !== "message" && source !== "ticket");
  const total = (key: "unread" | "urgent") => notifications.reduce((sum, source) => sum + (sources[source]?.[key] ?? 0), 0);
  return {
    unread: total("unread"),
    urgent: total("urgent"),
    messages: sources.message?.unread ?? 0,
    items: [...next.items, ...previous.items.filter((item) => kept(item.id))].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, PULSE_MAX),
    alarm: [...next.alarm, ...previous.alarm.filter(kept)].slice(0, PULSE_MAX),
    sources,
  };
}

/** The feed sources a change may add to or remove from (live updates). Areas without an entry never touch the feed. */
const AREA_SOURCES: Readonly<Partial<Record<LiveArea, readonly FeedSource[]>>> = {
  messages: ["message"],
  notifications: ["direct"],
  acks: ["delay", "extension", "task", "support", "trip", "direct"],
  holds: ["hold"],
  appeals: ["appeal"],
  tasks: ["task"],
  trips: ["trip"],
  delays: ["delay", "extension"],
  support: ["ticket", "support"],
};
export const FEED_AREAS = Object.keys(AREA_SOURCES) as LiveArea[];

/**
 * Whether a change can matter to the reader's feed. Task alerts go only to the people of the task, who are
 * told themselves; a chat signal matters when the other person wrote, or when this account read.
 */
export function touchesFeed(signal: LiveSignal, readerId: string): boolean {
  if (!AREA_SOURCES[signal.area]) return false;
  if (signal.area === "tasks") return !signal.wide;
  // An edited or deleted message may change a preview or a count.
  if (signal.chat?.event === "changed") return true;
  if (signal.chat) return (signal.chat.by === readerId) === (signal.chat.event === "read");
  return true;
}

/** The sources to read again after these changes; null: all. */
export function sourcesOf(signals: readonly LiveSignal[] | null): readonly FeedSource[] {
  if (signals === null) return FEED_SOURCES;
  return [...new Set(signals.flatMap((signal) => AREA_SOURCES[signal.area] ?? []))];
}

export type AlertTone = "chime" | "urgent";

/** The alarm repeats this often while a critical item is not acknowledged. */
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

export type PulseArrival = Readonly<{ id: string; urgent: boolean; critical?: boolean; /** When it happened (ms), to keep the newest first. */ at?: number; /** The welcome of a new account (`isWelcome`). */ welcome?: boolean }>;

/**
 * Which alert a new pulse calls for, given the ids already heard in this tab
 * session (null: the session's first check), and the ids now heard. Only new
 * notifications alert (user decision 2026-12-17): the first check of a session
 * and repeated checks are silent and show no pop-up, so refreshes and page
 * changes never repeat a sound. Critical items waiting are not lost: their
 * alarm loop and pop-ups follow `alarm`, not this. The welcome of a new account
 * is there before its first sign-in, so the first check does show it. An urgent or critical
 * arrival wins the sound over the chime. `fresh`: the items to show as pop-ups
 * (user request 2026-12-14), newest first.
 */
export function pulseTone(pulse: FeedPulse, seen: ReadonlySet<string> | null): { tone: AlertTone | null; seen: Set<string>; fresh: PulseArrival[] } {
  const next = new Set(seen ?? []);
  for (const item of pulse.items) next.add(item.id);
  const fresh = pulse.items.filter((item) => (seen === null ? item.welcome === true : !seen.has(item.id)));
  return { tone: fresh.some((item) => item.urgent) ? "urgent" : fresh.length > 0 ? "chime" : null, seen: next, fresh: [...fresh] };
}
