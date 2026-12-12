import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { hasPermission } from "@/features/auth/permissions";
import type { SystemRoleKey } from "@/lib/roles";
import { displayNames } from "@/features/tracking/server";
import { ACTIVE_SUPPORT_STATUSES, type SupportActor } from "@/features/support/model";
import { loadTicketFeed } from "@/features/support/server";
import { loadScope, scopeFilter } from "@/features/maintenance/server";
import type { NotificationCategory, NotificationPriority } from "@/i18n/types";
import { SUPERVISOR_IDLE_HOURS, SUPERVISOR_REMINDER_HOURS, escalationInputOf } from "@/features/monitor/escalation";
import { DAY_MS, STALE_TICKET_DAYS, idleDays, messagePreview, sortFeed, staleItemId, taskItemId, type Feed, type FeedItem } from "./model";
import { cardAlertFor, cardAudienceOf, taskAlertsFor, type CardAudience } from "./alerts";

/**
 * Operational notifications (Admin, Follow-up) and own notifications
 * (Maintenance Supervisor). Tables are server-only; callers authorize first,
 * then this module reads with the service role and scopes everything to the
 * given reader (their conversations, their read marks, their direct
 * notifications, and, for own feeds, the cards they supervise).
 */

export class NotificationStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`notifications ${operation} failed (${code ?? "unknown"})`);
    this.name = "NotificationStoreError";
    this.code = code;
  }
}

export function reportNotificationError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `notifications:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type Client = ReturnType<typeof createSupabaseAdminClient>;

const MESSAGE_WINDOW_DAYS = 14;
const LIMIT = 200;

type ParticipantRow = { conversation_id: string; user_id: string; last_read_at: string | null };
type MessageRow = { conversation_id: string; sender_id: string; body: string; created_at: string };

/** One item per direct conversation with messages from the other person in the window. */
async function messageItems(client: Client, readerId: string, now: number): Promise<FeedItem[]> {
  const mine = await client.from("conversation_participants").select("conversation_id,user_id,last_read_at").eq("user_id", readerId).limit(1000);
  if (mine.error) throw new NotificationStoreError("participants", mine.error.code);
  const own = (mine.data ?? []) as ParticipantRow[];
  if (own.length === 0) return [];
  const ids = own.map((row) => row.conversation_id);
  const since = new Date(now - MESSAGE_WINDOW_DAYS * DAY_MS).toISOString();
  const [others, incoming] = await Promise.all([
    client.from("conversation_participants").select("conversation_id,user_id,last_read_at").in("conversation_id", ids).neq("user_id", readerId).limit(2000),
    client.from("messages").select("conversation_id,sender_id,body,created_at").in("conversation_id", ids).neq("sender_id", readerId)
      .gte("created_at", since).order("created_at", { ascending: false }).limit(1000),
  ]);
  if (others.error) throw new NotificationStoreError("otherParticipants", others.error.code);
  if (incoming.error) throw new NotificationStoreError("messages", incoming.error.code);

  // Direct conversations only: exactly one other participant.
  const contactOf = new Map<string, string | null>();
  for (const row of (others.data ?? []) as ParticipantRow[]) contactOf.set(row.conversation_id, contactOf.has(row.conversation_id) ? null : row.user_id);
  const lastReadOf = new Map(own.map((row) => [row.conversation_id, row.last_read_at === null ? null : Date.parse(row.last_read_at)]));

  const byConversation = new Map<string, MessageRow[]>();
  for (const row of (incoming.data ?? []) as MessageRow[]) {
    if (!contactOf.get(row.conversation_id)) continue;
    byConversation.set(row.conversation_id, [...(byConversation.get(row.conversation_id) ?? []), row]);
  }
  const names = await displayNames(client, [...new Set([...byConversation.keys()].map((id) => contactOf.get(id)!))]);

  return [...byConversation].map(([conversationId, rows]): FeedItem => {
    const contactId = contactOf.get(conversationId)!;
    const lastRead = lastReadOf.get(conversationId) ?? null;
    const unread = rows.filter((row) => lastRead === null || Date.parse(row.created_at) > lastRead);
    const latest = unread[0] ?? rows[0]; // newest first
    return {
      id: `m:${contactId}`,
      source: "message",
      category: "messages",
      priority: "normal",
      occurredAt: new Date(latest.created_at).toISOString(),
      read: unread.length === 0,
      contactId,
      senderName: names.get(contactId)?.name ?? "—",
      preview: messagePreview(latest.body),
      unreadCount: unread.length,
    };
  });
}

/** Which maintenance cards a feed covers: every card, or only those in a reader's supervision scope. */
export type FeedCardScope = "all" | Readonly<{ ownerId: string }>;

/** PostgREST `or` filter for the cards a feed covers; null when none are in scope. */
async function cardFilterFor(client: Client, cards: FeedCardScope): Promise<string | null | "all"> {
  if (cards === "all") return "all";
  return scopeFilter(await loadScope(client, { id: cards.ownerId, unrestricted: false }), { vehicle: "vehicle_id", branch: "branch_id" });
}

const CARD_LIMIT = 2000;
/** Upper bound for the events of the cards read to evaluate escalations (same as the dashboards). */
const CARD_EVENT_LIMIT = 10000;
const HOUR_MS = 3_600_000;

type AlertCardRow = {
  id: string; card_number: number | string; title: string; stage: string; due_at: string | null; updated_at: string;
  vehicle: { plate_number: string } | null; branch: { name: string } | null;
};

/**
 * Open maintenance cards at the reader's stage of the late-card escalation
 * (`cardAlertFor`): the same rule and inputs as the dashboards' escalation
 * panels, so a card alerts here exactly when it is late there.
 */
async function cardAlertItems(client: Client, now: number, audience: CardAudience, cards: FeedCardScope): Promise<FeedItem[]> {
  const cardFilter = await cardFilterFor(client, cards);
  if (cardFilter === null) return [];
  let query = client.from("maintenance_cards").select("id,card_number,title,stage,due_at,updated_at,vehicle:vehicles(plate_number),branch:branches(name)")
    .eq("status", "open").order("updated_at", { ascending: true }).limit(CARD_LIMIT);
  if (cardFilter !== "all") {
    query = query.or(cardFilter);
  } else {
    // Without a scope, read only cards that can have reached the first stage for this reader (the Supervisor's
    // reminder starts earliest). Events can only make a card's activity later, so this never drops a late card.
    const lead = audience === "supervisor" ? SUPERVISOR_REMINDER_HOURS : 0;
    const idleBefore = new Date(now - (SUPERVISOR_IDLE_HOURS - lead) * HOUR_MS).toISOString();
    const dueBefore = new Date(now + lead * HOUR_MS).toISOString();
    query = query.or(`updated_at.lt."${idleBefore}",due_at.lt."${dueBefore}"`);
  }
  const result = await query;
  if (result.error) throw new NotificationStoreError("cards", result.error.code);
  const rows = (result.data ?? []) as unknown as AlertCardRow[];
  if (rows.length === 0) return [];

  type EventRow = { card_id: string; kind: string; created_at: string };
  const eventsOf = new Map<string, { kind: string; createdAt: string }[]>();
  const ids = rows.map((row) => row.id);
  // Chunked so the id list stays well inside URL limits; an incomplete read fails rather than missing activity.
  for (let index = 0; index < ids.length; index += 200) {
    const { data, error, count } = await client.from("maintenance_card_events").select("card_id,kind,created_at", { count: "exact" })
      .in("card_id", ids.slice(index, index + 200)).limit(CARD_EVENT_LIMIT);
    if (error) throw new NotificationStoreError("cardEvents", error.code);
    const list = (data ?? []) as EventRow[];
    if ((count ?? 0) > list.length) throw new NotificationStoreError("cardEvents", "incomplete");
    for (const row of list) eventsOf.set(row.card_id, [...(eventsOf.get(row.card_id) ?? []), { kind: row.kind, createdAt: row.created_at }]);
  }

  return rows.flatMap((row): FeedItem[] => {
    const input = escalationInputOf({ stage: row.stage, dueAt: row.due_at, updatedAt: row.updated_at }, eventsOf.get(row.id) ?? []);
    const alert = cardAlertFor(audience, input, now);
    if (!alert) return [];
    return [{
      id: staleItemId("c", row.id, alert.at),
      source: "card",
      category: "maintenance",
      priority: alert.priority,
      occurredAt: new Date(alert.at).toISOString(),
      read: false,
      cardId: row.id,
      number: Number(row.card_number),
      title: row.title,
      vehicle: row.vehicle?.plate_number ?? null,
      branch: row.branch?.name ?? null,
      alert: alert.kind,
      deadline: alert.deadline,
      reason: alert.reason,
    }];
  });
}

/** Active support tickets with no update for STALE_TICKET_DAYS (support desk only). */
async function stalledSupportItems(client: Client, now: number): Promise<FeedItem[]> {
  const cutoff = new Date(now - STALE_TICKET_DAYS * DAY_MS).toISOString();
  const tickets = await client.from("support_tickets").select("id,subject,updated_at")
    .in("status", [...ACTIVE_SUPPORT_STATUSES]).lt("updated_at", cutoff).order("updated_at", { ascending: true }).limit(LIMIT);
  if (tickets.error) throw new NotificationStoreError("tickets", tickets.error.code);
  return ((tickets.data ?? []) as { id: string; subject: string; updated_at: string }[]).flatMap((row): FeedItem[] => {
    const lastActivity = Date.parse(row.updated_at);
    const days = idleDays(lastActivity, now);
    if (days === null) return [];
    return [{
      id: staleItemId("s", row.id, lastActivity),
      source: "support",
      category: "support",
      priority: "urgent",
      occurredAt: new Date(lastActivity + STALE_TICKET_DAYS * DAY_MS).toISOString(),
      read: false,
      subject: row.subject,
      idleDays: days,
    }];
  });
}

type AlertTaskRow = {
  id: string; branch_id: string; description: string; status: "new" | "in_progress" | "completed";
  created_by: string; assignee_id: string; backup_id: string | null;
  started_at: string | null; started_by: string | null; completed_at: string | null; completed_by: string | null; due_at: string | null;
};
const TASK_ALERT_COLUMNS = "id,branch_id,description,status,created_by,assignee_id,backup_id,started_at,started_by,completed_at,completed_by,due_at";

/**
 * Assigned tasks (`taskAlertsFor`): for the person who assigned them, tasks
 * started or completed in the window; for them and the responsible and backup
 * person, open tasks past their due date.
 */
async function taskItems(client: Client, readerId: string, now: number): Promise<FeedItem[]> {
  const since = now - MESSAGE_WINDOW_DAYS * DAY_MS;
  const [assigned, late] = await Promise.all([
    client.from("assigned_tasks").select(TASK_ALERT_COLUMNS).eq("created_by", readerId).neq("status", "new")
      .gte("updated_at", new Date(since).toISOString()).order("updated_at", { ascending: false }).limit(LIMIT),
    client.from("assigned_tasks").select(TASK_ALERT_COLUMNS).or(`created_by.eq.${readerId},assignee_id.eq.${readerId},backup_id.eq.${readerId}`)
      .neq("status", "completed").lte("due_at", new Date(now).toISOString()).order("due_at", { ascending: true }).limit(LIMIT),
  ]);
  if (assigned.error) throw new NotificationStoreError("tasks", assigned.error.code);
  if (late.error) throw new NotificationStoreError("lateTasks", late.error.code);
  const rows = new Map<string, AlertTaskRow>();
  for (const row of [...(assigned.data ?? []), ...(late.data ?? [])] as AlertTaskRow[]) rows.set(row.id, row);
  if (rows.size === 0) return [];

  const people = new Set<string>();
  for (const row of rows.values()) for (const id of [row.assignee_id, row.started_by, row.completed_by]) if (id) people.add(id);
  const names = await displayNames(client, [...people]);
  const name = (id: string | null) => (id ? names.get(id)?.name ?? null : null);

  return [...rows.values()].flatMap((row) => taskAlertsFor(readerId, {
    status: row.status, createdBy: row.created_by, assigneeId: row.assignee_id, backupId: row.backup_id,
    startedAt: row.started_at, completedAt: row.completed_at, dueAt: row.due_at,
  }, now, since).map((alert): FeedItem => ({
    id: taskItemId(row.id, alert.kind, alert.at),
    source: "task",
    category: "tasks",
    priority: alert.priority,
    occurredAt: new Date(alert.at).toISOString(),
    read: false,
    taskId: row.id,
    branchId: row.branch_id,
    alert: alert.kind,
    description: messagePreview(row.description),
    person: name(alert.kind === "started" ? row.started_by : alert.kind === "completed" ? row.completed_by : row.assignee_id),
    dueAt: row.due_at,
    mine: row.created_by !== readerId,
  })));
}

type DirectRow = { id: string; category: NotificationCategory; priority: NotificationPriority; title: string; body: string | null; read_at: string | null; created_at: string };

async function directItems(client: Client, readerId: string, now: number): Promise<FeedItem[]> {
  const { data, error } = await client.from("notifications").select("id,category,priority,title,body,read_at,created_at")
    .eq("recipient_id", readerId).gte("created_at", new Date(now - MESSAGE_WINDOW_DAYS * DAY_MS).toISOString())
    .order("created_at", { ascending: false }).limit(LIMIT);
  if (error) throw new NotificationStoreError("direct", error.code);
  return ((data ?? []) as DirectRow[]).map((row): FeedItem => ({
    id: `n:${row.id}`,
    source: "direct",
    category: row.category,
    priority: row.priority,
    occurredAt: new Date(row.created_at).toISOString(),
    read: row.read_at !== null,
    title: row.title,
    body: row.body,
  }));
}

/** Support tickets with activity by others in the window; unread until the reader opens the ticket. */
async function supportItems(actor: SupportActor, now: number): Promise<FeedItem[]> {
  const tickets = await loadTicketFeed(actor, new Date(now - MESSAGE_WINDOW_DAYS * DAY_MS).toISOString());
  return tickets.map((ticket): FeedItem => ({
    id: `t:${ticket.id}`,
    source: "ticket",
    category: "support",
    priority: "normal",
    occurredAt: new Date(ticket.activityAt).toISOString(),
    read: !ticket.unread,
    ticketId: ticket.id,
    number: ticket.number,
    subject: ticket.subject,
    requester: ticket.createdByName,
    isNew: ticket.isNew,
  }));
}

/**
 * The reader's feed. `withMessages`: the reader may use Communications.
 * `support`: the reader may use Technical Support (`manage`: the support desk).
 * `cards`: which maintenance card alerts the reader receives (none when omitted).
 * `tasks`: the reader takes part in assigned tasks (assigns them or carries them out).
 */
export async function loadFeed(readerId: string, withMessages: boolean, options: {
  support?: { manage: boolean };
  cards?: Readonly<{ audience: CardAudience; scope: FeedCardScope }>;
  tasks?: boolean;
  now?: number;
} = {}): Promise<Feed> {
  const now = options.now ?? Date.now();
  const support = options.support;
  const client = createSupabaseAdminClient();
  const [messages, cards, stalledSupport, tasks, direct, tickets] = await Promise.all([
    withMessages ? messageItems(client, readerId, now) : Promise.resolve([]),
    options.cards ? cardAlertItems(client, now, options.cards.audience, options.cards.scope) : Promise.resolve([]),
    support?.manage ? stalledSupportItems(client, now) : Promise.resolve([]),
    options.tasks ? taskItems(client, readerId, now) : Promise.resolve([]),
    directItems(client, readerId, now),
    support ? supportItems({ id: readerId, manage: support.manage }, now) : Promise.resolve([]),
  ]);

  // Read marks of derived items (their ids carry the stage or event time).
  const derived = [...cards, ...stalledSupport, ...tasks];
  const readKeys = new Set<string>();
  for (let index = 0; index < derived.length; index += 200) {
    const { data, error } = await client.from("notification_item_reads").select("item_key").eq("user_id", readerId).in("item_key", derived.slice(index, index + 200).map((item) => item.id));
    if (error) throw new NotificationStoreError("reads", error.code);
    for (const row of (data ?? []) as { item_key: string }[]) readKeys.add(row.item_key);
  }
  const items = [...messages, ...derived.map((item) => ({ ...item, read: readKeys.has(item.id) })), ...direct, ...tickets];
  return { items: sortFeed(items).slice(0, LIMIT), generatedAt: new Date(now).toISOString() };
}

/** The reader may open a notifications feed (operational or own). */
export function canReadFeed(role: SystemRoleKey | null): boolean {
  return hasPermission(role, "notifications:operational") || hasPermission(role, "notifications:own");
}

/**
 * The feed for a signed-in reader, with the sources their permissions allow.
 * Caller authorizes with `canReadFeed`. Card alerts follow the reader's role
 * (`cardAudienceOf`); without `notifications:operational` they are limited to
 * the cards the reader supervises.
 */
export function loadFeedFor(reader: { id: string; role: SystemRoleKey }): Promise<Feed> {
  const audience = cardAudienceOf(reader.role);
  return loadFeed(reader.id, hasPermission(reader.role, "communications:manage"), {
    support: hasPermission(reader.role, "support:use") ? { manage: hasPermission(reader.role, "support:manage") } : undefined,
    cards: audience ? { audience, scope: hasPermission(reader.role, "notifications:operational") ? "all" : { ownerId: reader.id } } : undefined,
    tasks: hasPermission(reader.role, "tasks:assign") || hasPermission(reader.role, "tasks:assigned") || hasPermission(reader.role, "tasks:assign-transport"),
  });
}

/**
 * Marks a derived notification (card alert, stalled support ticket, assigned
 * task alert) read for this reader (idempotent). False when the card or ticket
 * is unknown or no longer open, or the task is not one of the reader's.
 */
export async function markStalledRead(readerId: string, source: "card" | "support" | "task", id: string, key: string): Promise<boolean> {
  const client = createSupabaseAdminClient();
  const found = source === "task"
    ? await client.from("assigned_tasks").select("id").eq("id", id).or(`created_by.eq.${readerId},assignee_id.eq.${readerId},backup_id.eq.${readerId}`).maybeSingle()
    : await client.from(source === "card" ? "maintenance_cards" : "support_tickets").select("id").eq("id", id)
      .in("status", source === "card" ? ["open"] : [...ACTIVE_SUPPORT_STATUSES]).maybeSingle();
  if (found.error) throw new NotificationStoreError("markTicket", found.error.code);
  if (!found.data) return false;
  const insert = await client.from("notification_item_reads").upsert({ user_id: readerId, item_key: key }, { onConflict: "user_id,item_key", ignoreDuplicates: true });
  if (insert.error) throw new NotificationStoreError("markRead", insert.error.code);
  return true;
}

/** Marks a notification addressed to this reader read; never touches anyone else's. */
export async function markDirectRead(readerId: string, id: string): Promise<boolean> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("notifications").update({ read_at: new Date().toISOString() })
    .eq("id", id).eq("recipient_id", readerId).is("read_at", null).select("id");
  if (error) throw new NotificationStoreError("markDirect", error.code);
  if ((data ?? []).length === 1) return true;
  const existing = await client.from("notifications").select("id").eq("id", id).eq("recipient_id", readerId).maybeSingle();
  if (existing.error) throw new NotificationStoreError("markDirectCheck", existing.error.code);
  return existing.data !== null;
}
