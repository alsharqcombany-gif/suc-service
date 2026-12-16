import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { hasPermission } from "@/features/auth/permissions";
import type { SystemRoleKey } from "@/lib/roles";
import { displayNames } from "@/features/tracking/server";
import { ACTIVE_SUPPORT_STATUSES, type SupportActor } from "@/features/support/model";
import { loadTicketFeed } from "@/features/support/server";
import type { NotificationCategory, NotificationPriority } from "@/i18n/types";
import { delayAudienceLevel, type Delay } from "@/features/delays/model";
import { listDecidedExtensions, listOpenDelays, listPendingExtensions, loadDelaySettings } from "@/features/delays/server";
import { DAY_MS, STALE_TICKET_DAYS, delayItemId, extensionItemId, idleDays, messagePreview, sortFeed, staleItemId, taskItemId, type Feed, type FeedItem } from "./model";
import { taskAlertsFor } from "./alerts";

/**
 * Operational notifications (Admin, Follow-up) and own notifications
 * (Maintenance Supervisor, Worker, Driver). Tables are server-only; callers
 * authorize first, then this module reads with the service role and scopes
 * everything to the given reader (their conversations, their read marks,
 * their direct notifications, the delays they hear about).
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
  const [mine, mark] = await Promise.all([
    client.from("conversation_participants").select("conversation_id,user_id,last_read_at").eq("user_id", readerId).limit(1000),
    client.from("notification_counter_marks").select("cleared_at").eq("user_id", readerId).eq("counter", "messages").maybeSingle(),
  ]);
  // A missing counter mark only means the badge counts every unread message.
  if (mark.error) reportNotificationError("counterMark", new NotificationStoreError("counterMark", mark.error.code));
  const clearedAt = mark.data ? Date.parse((mark.data as { cleared_at: string }).cleared_at) : null;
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
      unseenCount: clearedAt === null ? unread.length : unread.filter((row) => Date.parse(row.created_at) > clearedAt).length,
    };
  });
}

/**
 * Open delays the reader hears about (user decision 2026-12-13): their own
 * from L1, and from `minLevel` (Follow-up L2, Admin L3) any delay. One item
 * per level reached, so an escalation is unread again. Road incidents and
 * level 3 are urgent.
 */
async function delayItems(readerId: string, minLevel: 2 | 3 | null): Promise<FeedItem[]> {
  const delays = await listOpenDelays(minLevel ? { minLevel, orResponsible: readerId } : { responsibleId: readerId });
  return delays.map((delay: Delay): FeedItem => ({
    id: delayItemId(delay.id, delay.level),
    source: "delay",
    category: delay.kind === "road" ? "trips" : "maintenance",
    priority: delay.level === 3 || delay.kind === "road" ? "urgent" : "normal",
    occurredAt: delay.levelAt,
    read: false,
    delayId: delay.id,
    kind: delay.kind,
    type: delay.type,
    level: delay.level,
    paused: delay.paused,
    cardId: delay.cardId,
    number: delay.cardNumber,
    tripId: delay.tripId,
    vehicle: delay.plate,
    branch: delay.branchName,
    reason: delay.reason,
    responsible: delay.responsible,
    mine: delay.responsibleId === readerId,
  }));
}

const HOUR_MS = 3_600_000;

/**
 * Extension requests: pending ones for those who decide them, Follow-up and
 * the Admin both at once (user requirement 2026-12-15; previously the Admin
 * only after `extensionDecisionHours`). The Admin's item turns urgent once the
 * request is still undecided after `extensionDecisionHours`. Also decisions on
 * the reader's own requests in the window.
 */
async function extensionItems(readerId: string, decides: "followup" | "admin" | null, now: number): Promise<FeedItem[]> {
  const [pending, decided, settings] = await Promise.all([
    decides ? listPendingExtensions() : Promise.resolve([]),
    listDecidedExtensions({ since: new Date(now - MESSAGE_WINDOW_DAYS * DAY_MS).toISOString(), requestedBy: readerId, limit: 50 }),
    decides === "admin" ? loadDelaySettings() : Promise.resolve(null),
  ]);
  const adminAfter = (settings?.settings.maintenance.extensionDecisionHours ?? 24) * HOUR_MS;
  const items: FeedItem[] = [];
  for (const request of pending) {
    if (request.requestedById === readerId) continue;
    const created = Date.parse(request.createdAt);
    const overdue = decides === "admin" && now >= created + adminAfter;
    items.push({
      id: extensionItemId(request.id, "pending"), source: "extension", category: "approvals", priority: overdue ? "urgent" : "normal",
      occurredAt: new Date(created).toISOString(), read: false, requestId: request.id, cardId: request.cardId, number: request.cardNumber, vehicle: request.plate,
      state: "pending", requestedDueAt: request.requestedDueAt, requester: request.requestedBy, mine: false,
    });
  }
  for (const request of decided) {
    if (request.status === "pending" || !request.decidedAt) continue;
    items.push({
      id: extensionItemId(request.id, request.status), source: "extension", category: "approvals", priority: "normal",
      occurredAt: request.decidedAt, read: false, requestId: request.id, cardId: request.cardId, number: request.cardNumber, vehicle: request.plate,
      state: request.status, requestedDueAt: request.requestedDueAt, requester: request.decidedBy ?? "—", mine: true,
    });
  }
  return items;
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

type DirectRow = { id: string; category: NotificationCategory; priority: NotificationPriority; title: string; body: string | null; entity_type: string | null; entity_id: string | null; read_at: string | null; created_at: string };

async function directItems(client: Client, readerId: string, now: number): Promise<FeedItem[]> {
  const { data, error } = await client.from("notifications").select("id,category,priority,title,body,entity_type,entity_id,read_at,created_at")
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
    entityType: row.entity_type,
    entityId: row.entity_id,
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

/** Which of `keys` this reader has a row for in a per-reader key table (read marks, acknowledgements). */
async function itemKeys(client: Client, table: "notification_item_reads" | "notification_item_acks", readerId: string, keys: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let index = 0; index < keys.length; index += 200) {
    const { data, error } = await client.from(table).select("item_key").eq("user_id", readerId).in("item_key", keys.slice(index, index + 200));
    if (error) throw new NotificationStoreError(table === "notification_item_reads" ? "reads" : "acks", error.code);
    for (const row of (data ?? []) as { item_key: string }[]) found.add(row.item_key);
  }
  return found;
}

/**
 * The reader's feed. `withMessages`: the reader may use Communications.
 * `support`: the reader may use Technical Support (`manage`: the support desk).
 * `delays`: the lowest level of anyone's delays the reader hears about (their own always).
 * `extensions`: who decides extension requests (pending ones are shown), or null.
 * `tasks`: the reader takes part in assigned tasks (assigns them or carries them out).
 */
export async function loadFeed(readerId: string, withMessages: boolean, options: {
  support?: { manage: boolean };
  delays?: Readonly<{ minLevel: 2 | 3 | null }>;
  extensions?: "followup" | "admin" | null;
  tasks?: boolean;
  now?: number;
} = {}): Promise<Feed> {
  const now = options.now ?? Date.now();
  const support = options.support;
  const client = createSupabaseAdminClient();
  const [messages, delays, extensions, stalledSupport, tasks, direct, tickets] = await Promise.all([
    withMessages ? messageItems(client, readerId, now) : Promise.resolve([]),
    // Delays and extension requests fail on their own (logged): the rest of the feed still loads.
    options.delays ? delayItems(readerId, options.delays.minLevel).catch((error: unknown) => { reportNotificationError("delays", error); return [] as FeedItem[]; }) : Promise.resolve([]),
    extensionItems(readerId, options.extensions ?? null, now).catch((error: unknown) => { reportNotificationError("extensions", error); return [] as FeedItem[]; }),
    support?.manage ? stalledSupportItems(client, now) : Promise.resolve([]),
    options.tasks ? taskItems(client, readerId, now) : Promise.resolve([]),
    directItems(client, readerId, now),
    support ? supportItems({ id: readerId, manage: support.manage }, now) : Promise.resolve([]),
  ]);

  // Read marks of derived items (their ids carry the stage or event time) and acknowledgements of urgent
  // items (their alarm repeats until acknowledged): independent lookups, read together.
  const derived = [...delays, ...extensions, ...stalledSupport, ...tasks];
  const urgent = [...messages, ...derived, ...direct, ...tickets]
    .filter((item) => item.priority === "urgent" && item.source !== "message" && item.source !== "ticket").map((item) => item.id);
  const [readKeys, ackKeys] = await Promise.all([
    itemKeys(client, "notification_item_reads", readerId, derived.map((item) => item.id)),
    itemKeys(client, "notification_item_acks", readerId, urgent),
  ]);
  const marked = [...messages, ...derived.map((item) => ({ ...item, read: readKeys.has(item.id) })), ...direct, ...tickets];
  const items = marked.map((item) => (item.priority === "urgent" ? { ...item, acked: ackKeys.has(item.id) } : item));
  return { items: sortFeed(items).slice(0, LIMIT), generatedAt: new Date(now).toISOString() };
}

/** The reader may open a notifications feed (operational or own). */
export function canReadFeed(role: SystemRoleKey | null): boolean {
  return hasPermission(role, "notifications:operational") || hasPermission(role, "notifications:own");
}

/**
 * The feed for a signed-in reader, with the sources their permissions allow.
 * Caller authorizes with `canReadFeed`. Delays follow the reader's role
 * (`delayAudienceLevel`) plus their own; extension requests go to whoever
 * decides them.
 */
export function loadFeedFor(reader: { id: string; role: SystemRoleKey }): Promise<Feed> {
  const overrides = hasPermission(reader.role, "maintenance:extension-override");
  return loadFeed(reader.id, hasPermission(reader.role, "communications:manage"), {
    support: hasPermission(reader.role, "support:use") ? { manage: hasPermission(reader.role, "support:manage") } : undefined,
    delays: { minLevel: delayAudienceLevel(reader.role) },
    extensions: overrides ? "admin" : hasPermission(reader.role, "maintenance:extension-decide") ? "followup" : null,
    tasks: hasPermission(reader.role, "tasks:assign") || hasPermission(reader.role, "tasks:assigned") || hasPermission(reader.role, "tasks:assign-transport"),
  });
}

/**
 * Marks a derived notification (delay, extension request, stalled support
 * ticket, assigned task alert) read for this reader (idempotent). False when
 * the record is unknown, or the task is not one of the reader's. The caller
 * checks the reader may see a delay or request.
 */
export async function markStalledRead(readerId: string, source: "delay" | "extension" | "support" | "task", id: string, key: string): Promise<boolean> {
  const client = createSupabaseAdminClient();
  const found = source === "task"
    ? await client.from("assigned_tasks").select("id").eq("id", id).or(`created_by.eq.${readerId},assignee_id.eq.${readerId},backup_id.eq.${readerId}`).maybeSingle()
    : source === "delay" ? await client.from("delays").select("id").eq("id", id).maybeSingle()
    : source === "extension" ? await client.from("card_extension_requests").select("id").eq("id", id).maybeSingle()
    : await client.from("support_tickets").select("id").eq("id", id).in("status", [...ACTIVE_SUPPORT_STATUSES]).maybeSingle();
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

/** Records that the reader acknowledged this item (opened it or marked it read on its own); idempotent. */
export async function acknowledgeItem(readerId: string, key: string): Promise<void> {
  const client = createSupabaseAdminClient();
  const { error } = await client.from("notification_item_acks").upsert({ user_id: readerId, item_key: key }, { onConflict: "user_id,item_key", ignoreDuplicates: true });
  if (error) throw new NotificationStoreError("ack", error.code);
}

/**
 * Clears the reader's Messages counter through `through` (never later than
 * now): unread messages up to then stop counting on the badge, while every
 * conversation keeps its own unread state until it is opened. Never moves
 * the mark back.
 */
export async function clearMessagesCounter(readerId: string, through: number): Promise<void> {
  const client = createSupabaseAdminClient();
  const at = new Date(Math.min(through, Date.now())).toISOString();
  const current = await client.from("notification_counter_marks").select("cleared_at").eq("user_id", readerId).eq("counter", "messages").maybeSingle();
  if (current.error) throw new NotificationStoreError("counterRead", current.error.code);
  const existing = current.data as { cleared_at: string } | null;
  if (existing && Date.parse(existing.cleared_at) >= Date.parse(at)) return;
  const write = existing
    ? await client.from("notification_counter_marks").update({ cleared_at: at, updated_at: new Date().toISOString() }).eq("user_id", readerId).eq("counter", "messages").lt("cleared_at", at)
    : await client.from("notification_counter_marks").upsert({ user_id: readerId, counter: "messages", cleared_at: at }, { onConflict: "user_id,counter", ignoreDuplicates: true });
  if (write.error) throw new NotificationStoreError("counterWrite", write.error.code);
}
