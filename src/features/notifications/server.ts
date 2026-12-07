import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { hasPermission } from "@/features/auth/permissions";
import type { SystemRoleKey } from "@/lib/roles";
import { displayNames } from "@/features/tracking/server";
import { ACTIVE_SUPPORT_STATUSES, type SupportActor } from "@/features/support/model";
import { loadTicketFeed } from "@/features/support/server";
import { loadScope, scopeFilter } from "@/features/maintenance/server";
import type { NotificationCategory, NotificationPriority } from "@/i18n/types";
import { DAY_MS, STALE_TICKET_DAYS, idleDays, messagePreview, sortFeed, staleItemId, type Feed, type FeedItem } from "./model";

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

type CardRow = { id: string; title: string; updated_at: string; vehicle: { plate_number: string } | null; branch: { name: string } | null };

/** Which maintenance cards a feed covers: every card, or only those in a reader's supervision scope. */
export type FeedCardScope = "all" | Readonly<{ ownerId: string }>;

/** PostgREST `or` filter for the cards a feed covers; null when none are in scope. */
async function cardFilterFor(client: Client, cards: FeedCardScope): Promise<string | null | "all"> {
  if (cards === "all") return "all";
  return scopeFilter(await loadScope(client, { id: cards.ownerId, unrestricted: false }), { vehicle: "vehicle_id", branch: "branch_id" });
}

/**
 * Open maintenance cards and support tickets with no update for
 * STALE_TICKET_DAYS. Stalled tickets of other people are listed only for the
 * support desk (`withTickets`); cards only within `cards`.
 */
async function stalledTicketItems(client: Client, now: number, withTickets: boolean, cards: FeedCardScope): Promise<FeedItem[]> {
  const cutoff = new Date(now - STALE_TICKET_DAYS * DAY_MS).toISOString();
  const cardFilter = await cardFilterFor(client, cards);
  let cardQuery = client.from("maintenance_cards").select("id,title,updated_at,vehicle:vehicles(plate_number),branch:branches(name)")
    .eq("status", "open").lt("updated_at", cutoff).order("updated_at", { ascending: true }).limit(LIMIT);
  if (cardFilter !== null && cardFilter !== "all") cardQuery = cardQuery.or(cardFilter);
  const [cardRowsResult, tickets] = await Promise.all([
    cardFilter === null ? Promise.resolve({ data: [], error: null }) : cardQuery,
    withTickets
      ? client.from("support_tickets").select("id,subject,updated_at")
        .in("status", [...ACTIVE_SUPPORT_STATUSES]).lt("updated_at", cutoff).order("updated_at", { ascending: true }).limit(LIMIT)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (cardRowsResult.error) throw new NotificationStoreError("cards", cardRowsResult.error.code);
  if (tickets.error) throw new NotificationStoreError("tickets", tickets.error.code);

  const cardRows = (cardRowsResult.data ?? []) as unknown as CardRow[];
  // A task update is progress on its card too: the card's last activity is the latest of both.
  const lastTask = new Map<string, number>();
  if (cardRows.length > 0) {
    const tasks = await client.from("maintenance_tasks").select("card_id,updated_at").in("card_id", cardRows.map((row) => row.id)).limit(5000);
    if (tasks.error) throw new NotificationStoreError("tasks", tasks.error.code);
    for (const row of (tasks.data ?? []) as { card_id: string; updated_at: string }[]) {
      lastTask.set(row.card_id, Math.max(lastTask.get(row.card_id) ?? 0, Date.parse(row.updated_at)));
    }
  }

  const items: FeedItem[] = [];
  for (const row of cardRows) {
    const lastActivity = Math.max(Date.parse(row.updated_at), lastTask.get(row.id) ?? 0);
    const days = idleDays(lastActivity, now);
    if (days === null) continue;
    items.push({
      id: staleItemId("c", row.id, lastActivity),
      source: "card",
      category: "maintenance",
      priority: "urgent",
      occurredAt: new Date(lastActivity + STALE_TICKET_DAYS * DAY_MS).toISOString(),
      read: false,
      title: row.title,
      vehicle: row.vehicle?.plate_number ?? null,
      branch: row.branch?.name ?? null,
      idleDays: days,
    });
  }
  for (const row of (tickets.data ?? []) as { id: string; subject: string; updated_at: string }[]) {
    const lastActivity = Date.parse(row.updated_at);
    const days = idleDays(lastActivity, now);
    if (days === null) continue;
    items.push({
      id: staleItemId("s", row.id, lastActivity),
      source: "support",
      category: "support",
      priority: "urgent",
      occurredAt: new Date(lastActivity + STALE_TICKET_DAYS * DAY_MS).toISOString(),
      read: false,
      subject: row.subject,
      idleDays: days,
    });
  }
  return items;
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
 * `cards`: the stalled maintenance cards covered (every card by default).
 */
export async function loadFeed(readerId: string, withMessages: boolean, options: { support?: { manage: boolean }; cards?: FeedCardScope; now?: number } = {}): Promise<Feed> {
  const now = options.now ?? Date.now();
  const support = options.support;
  const client = createSupabaseAdminClient();
  const [messages, stalled, direct, tickets] = await Promise.all([
    withMessages ? messageItems(client, readerId, now) : Promise.resolve([]),
    stalledTicketItems(client, now, support?.manage ?? false, options.cards ?? "all"),
    directItems(client, readerId, now),
    support ? supportItems({ id: readerId, manage: support.manage }, now) : Promise.resolve([]),
  ]);

  // Read marks of stalled tickets (their ids carry the last activity).
  const readKeys = new Set<string>();
  if (stalled.length > 0) {
    const { data, error } = await client.from("notification_item_reads").select("item_key").eq("user_id", readerId).in("item_key", stalled.map((item) => item.id));
    if (error) throw new NotificationStoreError("reads", error.code);
    for (const row of (data ?? []) as { item_key: string }[]) readKeys.add(row.item_key);
  }
  const items = [...messages, ...stalled.map((item) => ({ ...item, read: readKeys.has(item.id) })), ...direct, ...tickets];
  return { items: sortFeed(items).slice(0, LIMIT), generatedAt: new Date(now).toISOString() };
}

/** The reader may open a notifications feed (operational or own). */
export function canReadFeed(role: SystemRoleKey | null): boolean {
  return hasPermission(role, "notifications:operational") || hasPermission(role, "notifications:own");
}

/**
 * The feed for a signed-in reader, with the sources their permissions allow.
 * Caller authorizes with `canReadFeed`. Without `notifications:operational`
 * the stalled cards are limited to those the reader supervises.
 */
export function loadFeedFor(reader: { id: string; role: SystemRoleKey }): Promise<Feed> {
  return loadFeed(reader.id, hasPermission(reader.role, "communications:manage"), {
    support: hasPermission(reader.role, "support:use") ? { manage: hasPermission(reader.role, "support:manage") } : undefined,
    cards: hasPermission(reader.role, "notifications:operational") ? "all" : { ownerId: reader.id },
  });
}

/** Marks a stalled-ticket notification read for this reader (idempotent). False when the ticket is unknown or no longer open. */
export async function markStalledRead(readerId: string, source: "card" | "support", id: string, key: string): Promise<boolean> {
  const client = createSupabaseAdminClient();
  const active = source === "card" ? ["open"] : [...ACTIVE_SUPPORT_STATUSES];
  const { data, error } = await client.from(source === "card" ? "maintenance_cards" : "support_tickets").select("id").eq("id", id).in("status", active).maybeSingle();
  if (error) throw new NotificationStoreError("markTicket", error.code);
  if (!data) return false;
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
