import "server-only";
import { inChunks } from "@/lib/supabase/in-chunks";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { hasPermission, travelerRolesFor } from "@/features/auth/permissions";
import type { SystemRoleKey, TravelerRole } from "@/lib/roles";
import { displayNames } from "@/features/tracking/server";
import { ACTIVE_SUPPORT_STATUSES, type SupportActor } from "@/features/support/model";
import { loadTicketFeed } from "@/features/support/server";
import type { NotificationCategory, NotificationPriority } from "@/i18n/types";
import { delayFloor, type Delay } from "@/features/delays/model";
import { listDecidedExtensions, listOpenDelays, listPendingExtensions, loadDelaySettings } from "@/features/delays/server";
import { DAY_MS, EARLIER_PAGE_SIZE, STALE_TICKET_DAYS, appealItemId, delayItemId, extensionItemId, feedDayStart, feedPage, holdItemId, idleDays, isAfterCursor, sortFeed, staleItemId, taskItemId, tripItemId, type Feed, type FeedCursor, type FeedItem, type FeedParts } from "./model";
import { REMINDER_LEAD_MS, taskAlertsFor } from "./alerts";
import { TRACKING_CONFIG } from "@/features/tracking/config";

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
type MessageRow = { conversation_id: string; sender_id: string; body: string; created_at: string; attachment_kind: string | null };

/** Unread conversations are looked up this many at a time (one indexed query each). */
const UNREAD_LOOKUP_BATCH = 20;

/**
 * One item per direct conversation: every conversation with unread incoming messages, whatever
 * their age (user decision 2026-12-17: the Messages badge counts them until the conversation is
 * opened), and read conversations with messages from the other person in the window.
 *
 * Unread is found without reading history: `conversations.last_message_at` (kept by trigger)
 * newer than the reader's `last_read_at` marks a candidate; each candidate then needs one query on
 * `messages_sender_idx (conversation_id, sender_id, created_at DESC)` for the contact's messages
 * after the last read: the newest one (preview) and their exact count.
 */
async function messageItems(client: Client, readerId: string, now: number): Promise<FeedItem[]> {
  const mine = await client.from("conversation_participants").select("conversation_id,user_id,last_read_at").eq("user_id", readerId).limit(1000);
  if (mine.error) throw new NotificationStoreError("participants", mine.error.code);
  const own = (mine.data ?? []) as ParticipantRow[];
  if (own.length === 0) return [];
  const ids = own.map((row) => row.conversation_id);
  const since = new Date(now - MESSAGE_WINDOW_DAYS * DAY_MS).toISOString();
  const [others, recent, activity] = await Promise.all([
    client.from("conversation_participants").select("conversation_id,user_id,last_read_at").in("conversation_id", ids).neq("user_id", readerId).limit(2000),
    client.from("messages").select("conversation_id,sender_id,body,created_at,attachment_kind").in("conversation_id", ids).neq("sender_id", readerId)
      .is("deleted_at", null).gte("created_at", since).order("created_at", { ascending: false }).limit(1000),
    // Direct conversations only: groups are listed by groupItems (with their own membership checks).
    client.from("conversations").select("id,last_message_at").in("id", ids).eq("kind", "direct").limit(1000),
  ]);
  if (others.error) throw new NotificationStoreError("otherParticipants", others.error.code);
  if (recent.error) throw new NotificationStoreError("messages", recent.error.code);
  if (activity.error) throw new NotificationStoreError("conversations", activity.error.code);

  // Direct conversations only: exactly one other participant, and not a group (a group of two looks the same).
  const direct = new Set(((activity.data ?? []) as { id: string }[]).map((row) => row.id));
  const contactOf = new Map<string, string | null>();
  for (const row of (others.data ?? []) as ParticipantRow[]) {
    if (direct.has(row.conversation_id)) contactOf.set(row.conversation_id, contactOf.has(row.conversation_id) ? null : row.user_id);
  }
  const lastReadOf = new Map(own.map((row) => [row.conversation_id, row.last_read_at]));

  // Candidates: something was written after the reader's last read (their own messages included, so checked below).
  const candidates = ((activity.data ?? []) as { id: string; last_message_at: string | null }[]).filter((row) => {
    const lastRead = lastReadOf.get(row.id) ?? null;
    return row.last_message_at !== null && contactOf.get(row.id) && (lastRead === null || Date.parse(row.last_message_at) >= Date.parse(lastRead));
  }).map((row) => row.id);
  const unread = new Map<string, { latest: MessageRow; count: number }>();
  for (let index = 0; index < candidates.length; index += UNREAD_LOOKUP_BATCH) {
    await Promise.all(candidates.slice(index, index + UNREAD_LOOKUP_BATCH).map(async (conversationId) => {
      const lastRead = lastReadOf.get(conversationId) ?? null;
      let query = client.from("messages").select("conversation_id,sender_id,body,created_at,attachment_kind", { count: "exact" })
        .eq("conversation_id", conversationId).eq("sender_id", contactOf.get(conversationId)!).is("deleted_at", null);
      if (lastRead !== null) query = query.gt("created_at", lastRead);
      const { data, count, error } = await query.order("created_at", { ascending: false }).limit(1);
      if (error) throw new NotificationStoreError("unreadMessages", error.code);
      const latest = (data ?? [])[0] as MessageRow | undefined;
      if (latest) unread.set(conversationId, { latest, count: count ?? 1 });
    }));
  }

  // Read conversations with recent messages from the other person: shown, not counted.
  const recentLatest = new Map<string, MessageRow>();
  for (const row of (recent.data ?? []) as MessageRow[]) {
    if (contactOf.get(row.conversation_id) && !recentLatest.has(row.conversation_id)) recentLatest.set(row.conversation_id, row); // newest first
  }
  const conversations = new Set([...unread.keys(), ...recentLatest.keys()]);
  const names = await displayNames(client, [...conversations].map((id) => contactOf.get(id)!));

  return [...conversations].map((conversationId): FeedItem => {
    const contactId = contactOf.get(conversationId)!;
    const pending = unread.get(conversationId);
    const latest = pending?.latest ?? recentLatest.get(conversationId)!;
    return {
      id: `m:${contactId}`,
      source: "message",
      category: "messages",
      priority: "normal",
      occurredAt: new Date(latest.created_at).toISOString(),
      read: pending === undefined,
      contactId,
      senderName: names.get(contactId)?.name ?? "—",
      preview: latest.body,
      unreadCount: pending?.count ?? 0,
      ...(latest.attachment_kind === "image" || latest.attachment_kind === "voice" ? { attachment: latest.attachment_kind } : {}),
    };
  });
}

/**
 * Groups with messages for the reader: read with the reader's own session through chat_group_list, which
 * checks membership again (removing members no longer eligible) and counts only what was written after they
 * joined. Opens the group (`m:<group id>`). Archived groups still notify (user decision 2026-12-22).
 */
async function groupItems(now: number): Promise<FeedItem[]> {
  const client = await createSupabaseServerClient();
  const { data, error } = await client.rpc("chat_group_list", { p_archived: false });
  if (error?.code === "PGRST202" || error?.code === "42883") return [];
  if (error) throw new NotificationStoreError("groups", error.code);
  const since = now - MESSAGE_WINDOW_DAYS * DAY_MS;
  type Row = { id: string; name: string; is_member: boolean; last_message_at: string | null; last_message_body: string | null; last_message_kind: string | null; last_message_event: string | null; last_message_deleted: boolean | null; unread_count: number };
  return ((data ?? []) as Row[])
    .filter((row) => row.is_member && row.last_message_at && (row.unread_count > 0 || Date.parse(row.last_message_at) >= since) && !row.last_message_event)
    .map((row): FeedItem => ({
      id: `m:${row.id}`,
      source: "message",
      category: "messages",
      priority: "normal",
      occurredAt: new Date(row.last_message_at!).toISOString(),
      read: row.unread_count === 0,
      contactId: row.id,
      senderName: row.name,
      preview: row.last_message_deleted ? "" : row.last_message_body ?? "",
      unreadCount: row.unread_count,
      ...(row.last_message_kind === "image" || row.last_message_kind === "voice" ? { attachment: row.last_message_kind } : {}),
    }));
}

/**
 * Open delays the reader hears about (user decision 2026-12-13): their own
 * from L1, and from `minLevel` (Follow-up L2, Admin L3) any delay. One item
 * per level reached, so an escalation is unread again. Road incidents and
 * level 3 are urgent.
 */
async function delayItems(readerId: string, role: SystemRoleKey | null, minLevel: 2 | 3 | null): Promise<FeedItem[]> {
  const hearing = { id: readerId, role };
  const delays = await listOpenDelays(minLevel ? { minLevel, orResponsible: readerId, hearing } : { responsibleId: readerId, hearing });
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
    responsibleId: delay.responsibleId,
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
  maintenance_card_id: string | null; accept_by: string | null; accepted_at: string | null; created_at: string; awaits_shift: boolean; scheduled_at: string | null; close_reason: string | null;
};
const TASK_ALERT_COLUMNS = "id,branch_id,description,status,created_by,assignee_id,backup_id,started_at,started_by,completed_at,completed_by,due_at,maintenance_card_id,accept_by,accepted_at,created_at,awaits_shift,scheduled_at,close_reason";

/**
 * Assigned tasks (`taskAlertsFor`): for the person who assigned them, tasks
 * started or completed in the window; for them and the responsible and backup
 * person, open tasks past their due date; for the person asked to accept one, the
 * offer; for each person who did not accept in time, that the task moved on. For the
 * responsible and backup person, reminders (2026-12-22): open tasks due within the
 * reminder lead; for the responsible person, tasks starting within it (the start time the Admin
 * set, or the shift a waiting task is offered in). For the person who assigned a task and the one who
 * started it, that the system closed it when its time ran out (2026-12-29).
 */
async function taskItems(client: Client, readerId: string, now: number): Promise<FeedItem[]> {
  const since = now - MESSAGE_WINDOW_DAYS * DAY_MS;
  const [assigned, late, offered, missed, waiting, closed] = await Promise.all([
    client.from("assigned_tasks").select(TASK_ALERT_COLUMNS).eq("created_by", readerId).neq("status", "new")
      .gte("updated_at", new Date(since).toISOString()).order("updated_at", { ascending: false }).limit(LIMIT),
    client.from("assigned_tasks").select(TASK_ALERT_COLUMNS).or(`created_by.eq.${readerId},assignee_id.eq.${readerId},backup_id.eq.${readerId}`)
      .neq("status", "completed").lte("due_at", new Date(now + REMINDER_LEAD_MS).toISOString()).order("due_at", { ascending: true }).limit(LIMIT),
    client.from("assigned_tasks").select(TASK_ALERT_COLUMNS).eq("assignee_id", readerId).eq("status", "new").not("accept_by", "is", null)
      .order("accept_by", { ascending: false }).limit(LIMIT),
    client.from("assigned_task_offers").select(`resolved_at,penalty_stars,task:assigned_tasks!inner(${TASK_ALERT_COLUMNS})`).eq("user_id", readerId).eq("status", "expired")
      .gte("resolved_at", new Date(since).toISOString()).order("resolved_at", { ascending: false }).limit(LIMIT),
    client.from("assigned_tasks").select(TASK_ALERT_COLUMNS).eq("assignee_id", readerId).eq("status", "new")
      .or(`awaits_shift.eq.true,scheduled_at.gt.${new Date(now).toISOString()}`).order("created_at", { ascending: true }).limit(LIMIT),
    client.from("assigned_tasks").select(TASK_ALERT_COLUMNS).eq("started_by", readerId).eq("close_reason", "auto")
      .gte("completed_at", new Date(since).toISOString()).order("completed_at", { ascending: false }).limit(LIMIT),
  ]);
  if (assigned.error) throw new NotificationStoreError("tasks", assigned.error.code);
  if (late.error) throw new NotificationStoreError("lateTasks", late.error.code);
  if (offered.error) throw new NotificationStoreError("offeredTasks", offered.error.code);
  if (missed.error) throw new NotificationStoreError("missedTasks", missed.error.code);
  if (waiting.error) throw new NotificationStoreError("waitingTasks", waiting.error.code);
  if (closed.error) throw new NotificationStoreError("closedTasks", closed.error.code);
  // A task with a start time to come starts then; the others waiting for the reader's shift when it begins: one lookup, only when there are some.
  const later = (row: AlertTaskRow) => row.scheduled_at !== null && Date.parse(row.scheduled_at) > now;
  let nextShift: string | null = null;
  if (((waiting.data ?? []) as AlertTaskRow[]).some((row) => row.awaits_shift && !later(row))) {
    const shift = await client.rpc("person_next_shift", { p_user: readerId });
    if (shift.error) throw new NotificationStoreError("nextShift", shift.error.code);
    nextShift = typeof shift.data === "string" ? shift.data : null;
  }
  const rows = new Map<string, AlertTaskRow>();
  for (const row of [...(assigned.data ?? []), ...(late.data ?? []), ...(offered.data ?? []), ...(waiting.data ?? []), ...(closed.data ?? [])] as AlertTaskRow[]) rows.set(row.id, row);
  const missedRows = (missed.data ?? []) as unknown as { resolved_at: string; penalty_stars: number; task: AlertTaskRow }[];
  const missedItems = missedRows.map((row): FeedItem => ({
    id: taskItemId(row.task.id, "missed", Date.parse(row.resolved_at)), source: "task", category: "tasks", priority: "normal",
    occurredAt: new Date(row.resolved_at).toISOString(), read: false, taskId: row.task.id, branchId: row.task.branch_id, cardId: row.task.maintenance_card_id,
    alert: "missed", description: row.task.description, person: null, dueAt: null, mine: true, starLost: row.penalty_stars > 0,
  }));
  if (rows.size === 0) return missedItems;

  const people = new Set<string>();
  for (const row of rows.values()) for (const id of [row.assignee_id, row.started_by, row.completed_by]) if (id) people.add(id);
  const names = await displayNames(client, [...people]);
  const name = (id: string | null) => (id ? names.get(id)?.name ?? null : null);

  return [...missedItems, ...[...rows.values()].flatMap((row) => taskAlertsFor(readerId, {
    status: row.status, createdBy: row.created_by, assigneeId: row.assignee_id, backupId: row.backup_id,
    startedAt: row.started_at, completedAt: row.completed_at, autoClosed: row.close_reason === "auto", startedBy: row.started_by, dueAt: row.due_at, acceptBy: row.accept_by, acceptedAt: row.accepted_at,
    createdAt: row.created_at, startsAt: row.assignee_id !== readerId ? null : later(row) ? row.scheduled_at : row.awaits_shift ? nextShift : null,
  }, now, since).map((alert): FeedItem => ({
    id: taskItemId(row.id, alert.kind, alert.at),
    source: "task",
    category: "tasks",
    priority: alert.priority,
    occurredAt: new Date(alert.at).toISOString(),
    read: false,
    taskId: row.id,
    branchId: row.branch_id,
    cardId: row.maintenance_card_id,
    alert: alert.kind,
    description: row.description,
    person: name(alert.kind === "started" ? row.started_by : alert.kind === "completed" ? row.completed_by : row.assignee_id),
    dueAt: row.due_at,
    mine: alert.kind === "offer" || alert.kind === "dueSoon" || alert.kind === "startsSoon" || row.created_by !== readerId,
    ...(alert.kind === "offer" ? { acceptBy: row.accepted_at === null ? row.accept_by : null } : {}),
    ...(alert.kind === "startsSoon" ? { startsAt: later(row) ? row.scheduled_at : nextShift, scheduled: later(row) } : {}),
  })))];
}

type HoldItemRow = {
  id: string; report_id: string | null; assigned_task_id: string | null; worker_id: string; status: string; requested_at: string; decided_at: string | null;
  report: { title: string | null; vehicle: { plate_number: string } | null } | null;
  assigned: { description: string; vehicle: { plate_number: string } | null } | null;
};
const HOLD_ITEM_COLUMNS = "id,report_id,assigned_task_id,worker_id,status,requested_at,decided_at,report:worker_work_reports!work_task_holds_report_id_fkey(title,vehicle:vehicles(plate_number)),assigned:assigned_tasks!work_task_holds_assigned_task_id_fkey(description,vehicle:vehicles(plate_number))";

/** Requests for a further hold (2026-12-20): pending ones for whoever decides them, and the decisions on the reader's own in the window. */
async function holdItems(client: Client, readerId: string, decides: boolean, now: number): Promise<FeedItem[]> {
  const since = new Date(now - MESSAGE_WINDOW_DAYS * DAY_MS).toISOString();
  const [pending, decided] = await Promise.all([
    decides ? client.from("work_task_holds").select(HOLD_ITEM_COLUMNS).eq("status", "requested").neq("worker_id", readerId).order("requested_at", { ascending: false }).limit(LIMIT) : Promise.resolve({ data: [], error: null }),
    client.from("work_task_holds").select(HOLD_ITEM_COLUMNS).eq("worker_id", readerId).gte("decided_at", since).order("decided_at", { ascending: false }).limit(50),
  ]);
  const error = pending.error ?? decided.error;
  if (error) throw new NotificationStoreError("holds", error.code);
  const rows = [...(pending.data ?? []), ...(decided.data ?? [])] as unknown as HoldItemRow[];
  if (rows.length === 0) return [];
  const names = await displayNames(client, [...new Set(rows.map((row) => row.worker_id))]);
  return rows.map((row): FeedItem => {
    const state = row.status === "requested" ? "pending" : row.status === "rejected" ? "rejected" : "approved";
    return {
      id: holdItemId(row.id, state), source: "hold", category: "approvals", priority: "normal",
      occurredAt: new Date(state === "pending" ? row.requested_at : row.decided_at ?? row.requested_at).toISOString(), read: false,
      holdId: row.id, reportId: row.report_id, assignedTaskId: row.assigned_task_id, state, worker: names.get(row.worker_id)?.name ?? "—",
      task: row.assigned ? row.assigned.description : row.report?.title || null,
      vehicle: (row.assigned ?? row.report)?.vehicle?.plate_number ?? null, mine: row.worker_id === readerId,
    };
  });
}

type AppealItemRow = {
  id: string; report_id: string; worker_id: string; status: string; created_at: string; decided_at: string | null;
  report: { title: string | null; vehicle: { plate_number: string } | null } | null;
};
const APPEAL_ITEM_COLUMNS = "id,report_id,worker_id,status,created_at,decided_at,report:worker_work_reports(title,vehicle:vehicles(plate_number))";

/**
 * Appeals against a poor evaluation (2026-12-22): open ones for the Admin, who decides them, and the decisions
 * in the window on tasks the reader is credited with. A withdrawn appeal is no longer news.
 */
async function appealItems(client: Client, readerId: string, decides: boolean, now: number): Promise<FeedItem[]> {
  const since = new Date(now - MESSAGE_WINDOW_DAYS * DAY_MS).toISOString();
  const [open, decided] = await Promise.all([
    decides ? client.from("work_report_appeals").select(APPEAL_ITEM_COLUMNS).eq("status", "open").order("created_at", { ascending: false }).limit(LIMIT) : Promise.resolve({ data: [], error: null }),
    client.from("work_report_appeals").select(APPEAL_ITEM_COLUMNS).contains("credited_ids", [readerId]).in("status", ["kept", "modified", "reopened"]).gte("decided_at", since).order("decided_at", { ascending: false }).limit(50),
  ]);
  const error = open.error ?? decided.error;
  if (error) throw new NotificationStoreError("appeals", error.code);
  const rows = [...(open.data ?? []), ...(decided.data ?? [])] as unknown as AppealItemRow[];
  if (rows.length === 0) return [];
  const names = await displayNames(client, [...new Set(rows.map((row) => row.worker_id))]);
  return rows.flatMap((row): FeedItem[] => {
    const state = row.status === "open" || row.status === "kept" || row.status === "modified" || row.status === "reopened" ? row.status : null;
    if (!state) return [];
    return [{
      id: appealItemId(row.id, state), source: "appeal", category: "approvals", priority: "normal",
      occurredAt: new Date(state === "open" ? row.created_at : row.decided_at ?? row.created_at).toISOString(), read: false,
      appealId: row.id, reportId: row.report_id, state, worker: names.get(row.worker_id)?.name ?? "—",
      task: row.report?.title || null, vehicle: row.report?.vehicle?.plate_number ?? null, mine: state !== "open",
    }];
  });
}

type DirectRow = { id: string; category: NotificationCategory; priority: NotificationPriority; title: string; body: string | null; entity_type: string | null; entity_id: string | null; read_at: string | null; created_at: string };

/**
 * Stored notifications addressed to the reader, newest first: from `from`, and with `before`
 * only those after that cursor (keyset: the database reads one page, never the whole history).
 * `truncatedAt`: the row limit was reached; the time of the oldest row read (see `feedPage`).
 */
async function directItems(client: Client, readerId: string, query: Readonly<{ from: number; before?: FeedCursor; limit: number }>): Promise<{ items: FeedItem[]; truncatedAt: number | null }> {
  let request = client.from("notifications").select("id,category,priority,title,body,entity_type,entity_id,read_at,created_at")
    .eq("recipient_id", readerId).gte("created_at", new Date(query.from).toISOString());
  // Feed times are whole milliseconds: rows within the cursor's millisecond are read again and sorted out below.
  if (query.before) request = request.lt("created_at", new Date(query.before.id === null ? query.before.at : query.before.at + 1).toISOString());
  const { data, error } = await request.order("created_at", { ascending: false }).limit(query.limit);
  if (error) throw new NotificationStoreError("direct", error.code);
  const rows = (data ?? []) as DirectRow[];
  const items = rows.map((row): FeedItem => ({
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
  const before = query.before;
  return {
    items: before ? items.filter((item) => isAfterCursor(item, before)) : items,
    truncatedAt: rows.length === query.limit ? Date.parse(rows[rows.length - 1].created_at) : null,
  };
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
  // 200 keys in one request were too long for its URL: a reader with that many alerts got no feed at all (QA 2026-12-24).
  const { data, error } = await inChunks<{ item_key: string }>(keys, (chunk) => client.from(table).select("item_key").eq("user_id", readerId).in("item_key", chunk));
  if (error) throw new NotificationStoreError(table === "notification_item_reads" ? "reads" : "acks", error.code);
  return new Set(data.map((row) => row.item_key));
}

/** Trips started this long ago or less raise a trip-start alert. */
const TRIP_ALERT_WINDOW_MS = 24 * 3_600_000;

type TripAlertRow = {
  id: string; driver_id: string | null; destination: string | null; started_at: string; ended_at: string | null;
  vehicle: { plate_number: string; status: string; branch: { name: string } | null } | null;
  branch: { name: string } | null;
};

/**
 * Trip starts (user decision 2026-12-17): every trip that started in the last
 * TRIP_ALERT_WINDOW_MS, whatever the vehicle, is an urgent item (tone and
 * 15-second pop-up) for readers with `trips:start-alerts`. A vehicle under
 * maintenance or flagged "needs follow-up" is named as one to track. A trip
 * still open after 3 hours raises a second urgent item (2026-12-20): Follow-up
 * reviews it and may close it.
 */
async function tripStartItems(client: Client, scope: readonly TravelerRole[], now: number): Promise<FeedItem[]> {
  // Each department hears only its own travelers' trips (2026-12-22): Drivers → Applications, the rest → Follow-up.
  if (scope.length === 0) return [];
  const longAfter = TRACKING_CONFIG.staleTripHours * HOUR_MS;
  const trips = (until: number) => client.from("trips")
    .select("id,driver_id,destination,started_at,ended_at,vehicle:vehicles!vehicle_id(plate_number,status,branch:branches(name)),branch:branches!branch_id(name)")
    .in("traveler_role", [...scope])
    .gte("started_at", new Date(now - TRIP_ALERT_WINDOW_MS).toISOString()).lte("started_at", new Date(until).toISOString())
    .order("started_at", { ascending: false }).limit(LIMIT);
  // Trips open for too long are read on their own: on a busy day newer trips filled the limit and their alert was lost.
  const [recent, open] = await Promise.all([trips(now), trips(now - longAfter).is("ended_at", null)]);
  const error = recent.error ?? open.error;
  if (error) throw new NotificationStoreError("trips", error.code);
  const found = [...(recent.data ?? []), ...(open.data ?? [])] as unknown as TripAlertRow[];
  const rows = [...new Map(found.map((row) => [row.id, row])).values()];
  if (rows.length === 0) return [];
  const names = await displayNames(client, [...new Set(rows.map((row) => row.driver_id).filter((id): id is string => typeof id === "string"))]);
  const entries = rows.flatMap((row) => [
    { row, long: false, at: Date.parse(row.started_at) },
    ...(row.ended_at === null && Date.parse(row.started_at) + longAfter <= now ? [{ row, long: true, at: Date.parse(row.started_at) + longAfter }] : []),
  ]);
  return entries.map(({ row, long, at }): FeedItem => ({
    id: tripItemId(row.id, long),
    source: "trip",
    category: "trips",
    priority: "urgent",
    occurredAt: new Date(at).toISOString(),
    read: false,
    ...(long ? { long: true } : {}),
    tripId: row.id,
    vehicle: row.vehicle?.plate_number ?? null,
    driver: row.driver_id ? names.get(row.driver_id)?.name ?? null : null,
    driverId: row.driver_id,
    ended: row.ended_at !== null,
    branch: row.branch?.name ?? row.vehicle?.branch?.name ?? null,
    destination: row.destination,
    vehicleState: row.vehicle?.status === "in_maintenance" ? "maintenance" : row.vehicle?.status === "needs_follow_up" ? "flagged" : null,
  }));
}

type FeedOptions = Readonly<{
  support?: { manage: boolean };
  delays?: Readonly<{ minLevel: 2 | 3 | null; role: SystemRoleKey | null }>;
  extensions?: "followup" | "admin" | null;
  tasks?: boolean;
  /** Trip starts of these travelers (monitoring department); none when absent or empty. */
  tripStarts?: readonly TravelerRole[];
  /** Requests for a further hold: shown to whoever decides them; the Worker's own decisions are always shown. */
  holds?: Readonly<{ decides: boolean }>;
  /** Appeals: the open ones for whoever decides them (Admin); the decisions for the credited Workers. */
  appeals?: Readonly<{ decides: boolean }>;
  /** Read only these sources (after a change that touches no other). Default: all. */
  only?: ReadonlySet<FeedItem["source"]>;
  now?: number;
  /** The signed-in session is the reader's own (not "view as"): groups are read with it. */
  ownSession?: boolean;
}>;

const DERIVED_SOURCES: ReadonlySet<FeedItem["source"]> = new Set(["delay", "extension", "support", "task", "trip", "hold", "appeal"]);

/** Every source but the stored notifications, before read marks: live sets, each already bounded. */
async function collectSources(client: Client, readerId: string, withMessages: boolean, options: FeedOptions, now: number): Promise<FeedItem[]> {
  const support = options.support;
  const reads = (source: FeedItem["source"]) => !options.only || options.only.has(source);
  const parts = await Promise.all([
    withMessages && reads("message") ? messageItems(client, readerId, now) : Promise.resolve([]),
    // A group failing does not hide the rest (logged).
    withMessages && options.ownSession && reads("message") ? groupItems(now).catch((error: unknown) => { reportNotificationError("groups", error); return [] as FeedItem[]; }) : Promise.resolve([]),
    // Delays and extension requests fail on their own (logged): the rest of the feed still loads.
    options.delays && reads("delay") ? delayItems(readerId, options.delays.role, options.delays.minLevel).catch((error: unknown) => { reportNotificationError("delays", error); return [] as FeedItem[]; }) : Promise.resolve([]),
    reads("extension") ? extensionItems(readerId, options.extensions ?? null, now).catch((error: unknown) => { reportNotificationError("extensions", error); return [] as FeedItem[]; }) : Promise.resolve([]),
    support?.manage && reads("support") ? stalledSupportItems(client, now) : Promise.resolve([]),
    options.tasks && reads("task") ? taskItems(client, readerId, now) : Promise.resolve([]),
    support && reads("ticket") ? supportItems({ id: readerId, manage: support.manage }, now) : Promise.resolve([]),
    options.tripStarts && options.tripStarts.length > 0 && reads("trip") ? tripStartItems(client, options.tripStarts, now).catch((error: unknown) => { reportNotificationError("trips", error); return [] as FeedItem[]; }) : Promise.resolve([]),
    options.holds && reads("hold") ? holdItems(client, readerId, options.holds.decides, now).catch((error: unknown) => { reportNotificationError("holds", error); return [] as FeedItem[]; }) : Promise.resolve([]),
    options.appeals && reads("appeal") ? appealItems(client, readerId, options.appeals.decides, now).catch((error: unknown) => { reportNotificationError("appeals", error); return [] as FeedItem[]; }) : Promise.resolve([]),
  ]);
  return parts.flat();
}

/**
 * Read marks of derived items (their ids carry the stage or event time) and acknowledgements of urgent
 * items (their alarm repeats until acknowledged): independent lookups, read together, for `items` only.
 */
async function markItems(client: Client, readerId: string, items: readonly FeedItem[]): Promise<FeedItem[]> {
  const derived = items.filter((item) => DERIVED_SOURCES.has(item.source)).map((item) => item.id);
  const urgent = items.filter((item) => item.priority === "urgent" && item.source !== "message" && item.source !== "ticket").map((item) => item.id);
  const [readKeys, ackKeys] = await Promise.all([
    itemKeys(client, "notification_item_reads", readerId, derived),
    itemKeys(client, "notification_item_acks", readerId, urgent),
  ]);
  return items.map((item) => {
    const marked = DERIVED_SOURCES.has(item.source) ? { ...item, read: readKeys.has(item.id) } : item;
    return marked.priority === "urgent" ? { ...marked, acked: ackKeys.has(item.id) } : marked;
  });
}

/**
 * The reader's feed. `withMessages`: the reader may use Communications.
 * `support`: the reader may use Technical Support (`manage`: the support desk).
 * `delays`: the lowest level of anyone's delays the reader hears about (their own always).
 * `extensions`: who decides extension requests (pending ones are shown), or null.
 * `tasks`: the reader takes part in assigned tasks (assigns them or carries them out).
 */
export async function loadFeed(readerId: string, withMessages: boolean, options: FeedOptions = {}): Promise<Feed> {
  const now = options.now ?? Date.now();
  const client = createSupabaseAdminClient();
  const [sources, direct] = await Promise.all([
    collectSources(client, readerId, withMessages, options, now),
    !options.only || options.only.has("direct") ? directItems(client, readerId, { from: now - MESSAGE_WINDOW_DAYS * DAY_MS, limit: LIMIT }) : { items: [] },
  ]);
  const items = await markItems(client, readerId, [...sources, ...direct.items]);
  return { items: sortFeed(items).slice(0, LIMIT), generatedAt: new Date(now).toISOString() };
}

/** Stored notifications read per Earlier page beyond the page itself (rows of the cursor's millisecond read again). */
const EARLIER_DIRECT_SLACK = 40;

/**
 * The Notifications page in two parts (user request 2026-12-17): `today` (Saudi day), every item; and
 * `earlier`, one page of `EARLIER_PAGE_SIZE` items after `earlier.after` (null: the first page, which
 * starts where today starts). Live sources are bounded sets; stored notifications are read one page
 * at a time from the database. Read marks are looked up only for the items returned.
 */
export async function loadFeedParts(readerId: string, withMessages: boolean, parts: Readonly<{ today: boolean; earlier?: Readonly<{ after: FeedCursor | null }> }>, options: FeedOptions = {}): Promise<FeedParts> {
  const now = options.now ?? Date.now();
  const todayStart = feedDayStart(now);
  const windowStart = now - MESSAGE_WINDOW_DAYS * DAY_MS;
  // The Earlier section never reaches into today, whatever cursor the browser sends.
  const requested = parts.earlier?.after ?? null;
  const cursor: FeedCursor | null = !parts.earlier ? null : requested === null || requested.at >= todayStart ? { at: todayStart, id: null } : requested;
  const client = createSupabaseAdminClient();
  const [sources, todayDirect, earlierDirect] = await Promise.all([
    collectSources(client, readerId, withMessages, options, now),
    parts.today ? directItems(client, readerId, { from: todayStart, limit: LIMIT }) : Promise.resolve(null),
    cursor ? directItems(client, readerId, { from: windowStart, before: cursor, limit: EARLIER_PAGE_SIZE + EARLIER_DIRECT_SLACK }) : Promise.resolve(null),
  ]);
  const today = todayDirect ? sortFeed([...sources.filter((item) => Date.parse(item.occurredAt) >= todayStart), ...todayDirect.items]).slice(0, LIMIT) : [];
  const page = cursor && earlierDirect
    ? feedPage([...sources.filter((item) => isAfterCursor(item, cursor)), ...earlierDirect.items], EARLIER_PAGE_SIZE, earlierDirect.truncatedAt)
    : null;
  const marked = await markItems(client, readerId, [...today, ...(page?.items ?? [])]);
  return {
    today: marked.slice(0, today.length),
    earlier: page ? { items: marked.slice(today.length), hasMore: page.hasMore } : null,
    generatedAt: new Date(now).toISOString(),
    todayStart,
  };
}

/** The reader may open a notifications feed (operational or own). */
export function canReadFeed(role: SystemRoleKey | null): boolean {
  return hasPermission(role, "notifications:operational") || hasPermission(role, "notifications:own");
}

/** `viewedBy`: read while viewing the account (the session is someone else's). */
type FeedReader = Readonly<{ id: string; role: SystemRoleKey; viewedBy?: unknown }>;

/**
 * The sources a signed-in reader's permissions allow. Delays follow the reader's role
 * (`delayFloor`, then `hearsDelay` per delay: department, traveler and level) plus their own; extension requests go to whoever decides them.
 */
function feedOptionsFor(reader: FeedReader): { withMessages: boolean; options: FeedOptions } {
  const overrides = hasPermission(reader.role, "maintenance:extension-override");
  return {
    withMessages: hasPermission(reader.role, "communications:manage"),
    options: {
      ownSession: !reader.viewedBy,
      support: hasPermission(reader.role, "support:use") ? { manage: hasPermission(reader.role, "support:manage") } : undefined,
      delays: { minLevel: delayFloor(reader.role), role: reader.role },
      extensions: overrides ? "admin" : hasPermission(reader.role, "maintenance:extension-decide") ? "followup" : null,
      tasks: hasPermission(reader.role, "tasks:assign") || hasPermission(reader.role, "tasks:assigned") || hasPermission(reader.role, "tasks:assign-transport"),
      tripStarts: hasPermission(reader.role, "trips:start-alerts") ? travelerRolesFor(reader.role) : undefined,
      holds: hasPermission(reader.role, "work:hold-decide") || hasPermission(reader.role, "work:submit") ? { decides: hasPermission(reader.role, "work:hold-decide") } : undefined,
      appeals: hasPermission(reader.role, "appeals:decide") || hasPermission(reader.role, "appeals:submit") ? { decides: hasPermission(reader.role, "appeals:decide") } : undefined,
    },
  };
}

/** The whole feed for a signed-in reader (badges, sound, header inbox, dashboards). Caller authorizes with `canReadFeed`. */
export function loadFeedFor(reader: FeedReader, only?: ReadonlySet<FeedItem["source"]>): Promise<Feed> {
  const { withMessages, options } = feedOptionsFor(reader);
  return loadFeed(reader.id, withMessages, { ...options, only });
}

/** The Notifications page parts for a signed-in reader (see `loadFeedParts`). Caller authorizes with `canReadFeed`. */
export function loadFeedPartsFor(reader: FeedReader, parts: Parameters<typeof loadFeedParts>[2]): Promise<FeedParts> {
  const { withMessages, options } = feedOptionsFor(reader);
  return loadFeedParts(reader.id, withMessages, parts, options);
}

/** What a Notifications page shows when it opens: today, and the first Earlier page. */
export function loadNotificationsPageFor(reader: { id: string; role: SystemRoleKey }): Promise<FeedParts> {
  return loadFeedPartsFor(reader, { today: true, earlier: { after: null } });
}

/**
 * Marks a derived notification (delay, extension request, stalled support
 * ticket, assigned task alert) read for this reader (idempotent). False when
 * the record is unknown, or the task (or hold) is not one of the reader's. The caller
 * checks the reader may see a delay or request.
 */
export async function markStalledRead(readerId: string, source: "delay" | "extension" | "support" | "task" | "trip" | "hold" | "appeal", id: string, key: string, decidesHolds = false, travelers: readonly TravelerRole[] = [], decidesAppeals = false): Promise<boolean> {
  const client = createSupabaseAdminClient();
  // A person who did not accept a task in time hears of it, but is no longer one of its people.
  if (source === "task" && key.includes(":m:")) {
    const asked = await client.from("assigned_task_offers").select("id").eq("task_id", id).eq("user_id", readerId).limit(1);
    if (asked.error) throw new NotificationStoreError("markOffer", asked.error.code);
    if ((asked.data ?? []).length === 0) return false;
    return markItemRead(client, readerId, key);
  }
  const found = source === "appeal"
    // An appeal is the Admin's to decide, or its credited Workers' to hear of (2026-12-22).
    ? await (decidesAppeals ? client.from("work_report_appeals").select("id").eq("id", id) : client.from("work_report_appeals").select("id").eq("id", id).contains("credited_ids", [readerId])).maybeSingle()
    : source === "hold"
    ? await (decidesHolds ? client.from("work_task_holds").select("id").eq("id", id) : client.from("work_task_holds").select("id").eq("id", id).eq("worker_id", readerId)).maybeSingle()
    : source === "task"
    ? await client.from("assigned_tasks").select("id").eq("id", id).or(`created_by.eq.${readerId},assignee_id.eq.${readerId},backup_id.eq.${readerId}`).maybeSingle()
    : source === "delay" ? await client.from("delays").select("id").eq("id", id).maybeSingle()
    // A trip start is the reader's only when it is one of their travelers' trips (2026-12-22).
    : source === "trip" ? await client.from("trips").select("id").eq("id", id).in("traveler_role", travelers.length > 0 ? [...travelers] : ["-"]).maybeSingle()
    : source === "extension" ? await client.from("card_extension_requests").select("id").eq("id", id).maybeSingle()
    : await client.from("support_tickets").select("id").eq("id", id).in("status", [...ACTIVE_SUPPORT_STATUSES]).maybeSingle();
  if (found.error) throw new NotificationStoreError("markTicket", found.error.code);
  if (!found.data) return false;
  return markItemRead(client, readerId, key);
}

async function markItemRead(client: Client, readerId: string, key: string): Promise<boolean> {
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
