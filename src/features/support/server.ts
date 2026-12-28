import "server-only";
import { derivedId, fileKey, putFile, syncContext } from "@/features/offline/context";
import { hasPermission, resolveEffectiveRole } from "@/features/auth/permissions";
import { detectStoredImage, PHOTO_MAX_BYTES, type PhotoType } from "@/features/photos/model";
import { isViewingAs } from "@/features/auth/session";
import { inChunks } from "@/lib/supabase/in-chunks";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { SystemRoleKey } from "@/lib/roles";
import { accountLabel } from "@/features/auth/display-name";
import {
  ACTIVE_SUPPORT_STATUSES,
  canCreateTicket,
  canChangeStatus,
  canReply,
  canViewTicket,
  isFinishedStatus,
  isSupportStatus,
  isUnread,
  MAX_ATTACHMENTS,
  statusAfterReply,
  type SupportActor,
  type SupportAttachment,
  type SupportError,
  type SupportPerson,
  type SupportStatus,
  type SupportTicketDetail,
  type SupportTicketSummary,
  type SupportTimelineEntry,
} from "./model";
import { loadAccounts } from "@/features/auth/account-directory";

/**
 * Technical Support data access. The tables are server-only (see
 * supabase/migrations/20261206270000_support_tickets.sql), so this module uses
 * the service role, and only after the caller passed `authorize("support:use")`.
 * Every query is scoped here: an account without `support:manage` only ever
 * reads or changes tickets it created. Images live in the private
 * `support-attachments` bucket and are served through short-lived signed URLs.
 */

const BUCKET = "support-attachments";
const SIGNED_URL_SECONDS = 600;
const LIST_LIMIT = 500;
const MISSING_SCHEMA_CODES = new Set(["PGRST205", "PGRST204", "PGRST200", "42P01", "42703"]);

type Client = ReturnType<typeof createSupabaseAdminClient>;

export class SupportStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    // Codes only: PostgREST messages may echo submitted values.
    super(`support ${operation} failed (${code ?? "unknown"})`);
    this.name = "SupportStoreError";
    this.code = code;
  }
}

/** Structured, payload-free error line (never logs ticket text). */
export function reportSupportError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `support:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

export function supportErrorFrom(error: unknown): SupportError {
  if (error instanceof SupportStoreError && error.code !== undefined && MISSING_SCHEMA_CODES.has(error.code)) return "notConfigured";
  if (error instanceof SupportStoreError && error.code === "23514") return "invalid";
  return "failed";
}

export function supportActorOf(user: { id: string; role: SystemRoleKey | null }): SupportActor {
  return { id: user.id, manage: hasPermission(user.role, "support:manage") };
}

// ── People ──────────────────────────────────────────────────────────────────

type Directory = Map<string, SupportPerson & { manage: boolean }>;

function personOf(user: { id: string; email?: string | null; app_metadata?: unknown; user_metadata?: unknown }): SupportPerson & { manage: boolean } {
  // The same rule as sign-in: Developer counts only for the designated account.
  const role = resolveEffectiveRole(user, process.env.DEVELOPER_EMAIL);
  return { id: user.id, name: accountLabel(user), role, manage: hasPermission(role, "support:manage") };
}

/** Every account, or (`rows`) only the people these tickets name: their creator, assignee and last writer. */
async function loadDirectory(client: Client, rows?: readonly TicketRow[]): Promise<Directory> {
  const ids = rows ? [...new Set(rows.flatMap((row) => [row.created_by, row.assigned_to, row.last_message_by]).filter((id): id is string => Boolean(id)))] : undefined;
  if (ids && ids.length === 0) return new Map();
  const users = await loadAccounts(client, ids ? { ids } : {}).catch((error: { code?: string }) => { throw new SupportStoreError("users", error.code); });
  return new Map(users.map((user) => [user.id, personOf(user)]));
}

// ── Rows ────────────────────────────────────────────────────────────────────

const TICKET_COLUMNS = "id,ticket_number,subject,description,status,created_by,assigned_to,closed_at,created_at,updated_at,last_message_at,last_message_by";

type TicketRow = {
  id: string;
  ticket_number: number;
  subject: string;
  description: string;
  status: string;
  created_by: string;
  assigned_to: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
  last_message_at: string | null;
  last_message_by: string | null;
};

type MessageRow = { id: string; author_id: string; kind: SupportTimelineEntry["kind"]; body: string | null; status: string | null; assigned_to: string | null; created_at: string };
type AttachmentRow = { id: string; message_id: string | null; storage_path: string; content_type: string };

function access(row: TicketRow) {
  return { createdBy: row.created_by, status: (isSupportStatus(row.status) ? row.status : "open") as SupportStatus };
}

function activity(row: TicketRow) {
  return { at: row.last_message_at ?? row.created_at, by: row.last_message_by ?? row.created_by };
}

function toSummary(row: TicketRow, directory: Directory, actor: SupportActor, lastReadAt: string | null): SupportTicketSummary {
  const creator = directory.get(row.created_by);
  const last = activity(row);
  return {
    id: row.id,
    number: Number(row.ticket_number),
    subject: row.subject,
    status: access(row).status,
    createdBy: row.created_by,
    createdByName: creator?.name ?? "—",
    createdByRole: creator?.role ?? null,
    assignedTo: row.assigned_to,
    assignedToName: row.assigned_to ? (directory.get(row.assigned_to)?.name ?? "—") : null,
    createdAt: row.created_at,
    activityAt: last.at,
    unread: isUnread(actor, { createdBy: row.created_by, activityAt: last.at, activityBy: last.by }, lastReadAt),
  };
}

async function fetchTicket(client: Client, ticketId: string): Promise<TicketRow | null> {
  const { data, error } = await client.from("support_tickets").select(TICKET_COLUMNS).eq("id", ticketId).maybeSingle();
  if (error) throw new SupportStoreError("ticket", error.code);
  return (data as TicketRow | null) ?? null;
}

async function readMarks(client: Client, userId: string, ticketIds: readonly string[]): Promise<Map<string, string>> {
  if (ticketIds.length === 0) return new Map();
  const { data, error } = await inChunks(ticketIds, (chunk) => client.from("support_ticket_reads").select("ticket_id,last_read_at").eq("user_id", userId).in("ticket_id", chunk));
  if (error) throw new SupportStoreError("reads", error.code);
  return new Map(((data ?? []) as { ticket_id: string; last_read_at: string }[]).map((row) => [row.ticket_id, row.last_read_at]));
}

/**
 * Marks the ticket read up to the activity the reader was shown (database
 * time, so clock differences cannot hide a later reply).
 */
async function markRead(client: Client, userId: string, row: TicketRow) {
  // "View as" is view only: opening a ticket must not change the viewed person's unread state.
  if (await isViewingAs()) return;
  const { error } = await client.from("support_ticket_reads").upsert({ user_id: userId, ticket_id: row.id, last_read_at: activity(row).at }, { onConflict: "user_id,ticket_id" });
  // A missing read mark must not fail the page; it only leaves the ticket marked unread.
  if (error) reportSupportError("markRead", new SupportStoreError("markRead", error.code));
}

/** The tickets this reader may see: all for support, otherwise their own. */
async function fetchVisibleTickets(client: Client, actor: SupportActor): Promise<TicketRow[]> {
  let query = client.from("support_tickets").select(TICKET_COLUMNS).order("updated_at", { ascending: false }).limit(LIST_LIMIT);
  if (!actor.manage) query = query.eq("created_by", actor.id);
  const { data, error } = await query;
  if (error) throw new SupportStoreError("list", error.code);
  return (data ?? []) as TicketRow[];
}

// ── Reads ───────────────────────────────────────────────────────────────────

export type SupportWorkspaceData = Readonly<{ tickets: SupportTicketSummary[] }>;

/** The reader's ticket list. */
export async function loadSupportWorkspace(actor: SupportActor): Promise<SupportWorkspaceData> {
  const client = createSupabaseAdminClient();
  const [rows, directory] = await Promise.all([fetchVisibleTickets(client, actor), loadDirectory(client)]);
  const reads = await readMarks(client, actor.id, rows.map((row) => row.id));
  return {
    tickets: rows.map((row) => toSummary(row, directory, actor, reads.get(row.id) ?? null)),
  };
}

/** Tickets with activity the reader has not seen (sidebar badge, notifications). */
export async function loadUnreadTickets(actor: SupportActor): Promise<SupportTicketSummary[]> {
  const client = createSupabaseAdminClient();
  const rows = await fetchVisibleTickets(client, actor);
  const reads = await readMarks(client, actor.id, rows.map((row) => row.id));
  const unreadRows = rows.filter((row) => {
    const last = activity(row);
    return isUnread(actor, { createdBy: row.created_by, activityAt: last.at, activityBy: last.by }, reads.get(row.id) ?? null);
  });
  if (unreadRows.length === 0) return [];
  const directory = await loadDirectory(client, unreadRows);
  return unreadRows.map((row) => toSummary(row, directory, actor, reads.get(row.id) ?? null));
}

/** Unfinished tickets whose last word is not the reader's own: support still has to answer them. The longest wait first. */
export async function loadTicketsToAnswer(actor: SupportActor): Promise<SupportTicketSummary[]> {
  if (!actor.manage) return [];
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("support_tickets").select(TICKET_COLUMNS).in("status", [...ACTIVE_SUPPORT_STATUSES]).order("updated_at", { ascending: true }).limit(LIST_LIMIT);
  if (error) throw new SupportStoreError("toAnswer", error.code);
  const rows = ((data ?? []) as TicketRow[]).filter((row) => activity(row).by !== actor.id);
  if (rows.length === 0) return [];
  const directory = await loadDirectory(client, rows);
  return rows.map((row) => toSummary(row, directory, actor, null));
}

export type SupportFeedTicket = SupportTicketSummary & Readonly<{ isNew: boolean }>;

/**
 * Tickets that concern the reader (support: every ticket; everyone else:
 * their own) with activity by someone else since `since`, read or
 * not. `isNew`: nothing has happened since another account created it.
 */
export async function loadTicketFeed(actor: SupportActor, since: string): Promise<SupportFeedTicket[]> {
  const client = createSupabaseAdminClient();
  const rows = (await fetchVisibleTickets(client, actor)).filter((row) => {
    const last = activity(row);
    return last.by !== actor.id && Date.parse(last.at) >= Date.parse(since);
  });
  if (rows.length === 0) return [];
  const [reads, directory] = await Promise.all([readMarks(client, actor.id, rows.map((row) => row.id)), loadDirectory(client, rows)]);
  return rows.map((row) => ({ ...toSummary(row, directory, actor, reads.get(row.id) ?? null), isNew: row.last_message_at === null && row.created_by !== actor.id }));
}

async function signedUrls(client: Client, paths: readonly string[]): Promise<Map<string, string>> {
  if (paths.length === 0) return new Map();
  const signed = await client.storage.from(BUCKET).createSignedUrls([...paths], SIGNED_URL_SECONDS);
  if (signed.error) reportSupportError("sign", new SupportStoreError("sign", signed.error.name));
  return new Map((signed.data ?? []).flatMap((entry) => (entry.path && entry.signedUrl ? [[entry.path, entry.signedUrl] as const] : [])));
}

async function buildDetail(client: Client, row: TicketRow, actor: SupportActor, directory: Directory): Promise<SupportTicketDetail> {
  const [messages, attachments] = await Promise.all([
    client.from("support_ticket_messages").select("id,author_id,kind,body,status,assigned_to,created_at").eq("ticket_id", row.id).order("created_at", { ascending: true }).limit(1000),
    client.from("support_ticket_attachments").select("id,message_id,storage_path,content_type").eq("ticket_id", row.id).order("created_at", { ascending: true }).limit(200),
  ]);
  if (messages.error) throw new SupportStoreError("messages", messages.error.code);
  if (attachments.error) throw new SupportStoreError("attachments", attachments.error.code);
  const attachmentRows = (attachments.data ?? []) as AttachmentRow[];
  const urls = await signedUrls(client, attachmentRows.map((attachment) => attachment.storage_path));

  const summary = toSummary(row, directory, actor, new Date().toISOString());
  return {
    ticket: { ...summary, unread: false, description: row.description, closedAt: row.closed_at },
    timeline: ((messages.data ?? []) as MessageRow[]).map((message) => {
      const author = directory.get(message.author_id);
      return {
        id: message.id,
        kind: message.kind,
        authorId: message.author_id,
        authorName: author?.name ?? "—",
        authorIsSupport: author?.manage === true && message.author_id !== row.created_by,
        body: message.body,
        status: isSupportStatus(message.status) ? message.status : null,
        assignedTo: message.assigned_to,
        assignedToName: message.assigned_to ? (directory.get(message.assigned_to)?.name ?? "—") : null,
        createdAt: message.created_at,
      };
    }),
    attachments: attachmentRows.map((attachment): SupportAttachment => ({
      id: attachment.id,
      messageId: attachment.message_id,
      url: urls.get(attachment.storage_path) ?? null,
      contentType: attachment.content_type,
    })),
  };
}

/**
 * One ticket with its timeline and images, and marks it read for the reader.
 * A ticket the reader may not see is reported as not found, so ids cannot be probed.
 */
export async function loadTicketDetail(actor: SupportActor, ticketId: string): Promise<SupportTicketDetail | null> {
  const client = createSupabaseAdminClient();
  const row = await fetchTicket(client, ticketId);
  if (!row || !canViewTicket(actor, access(row))) return null;
  const detail = await buildDetail(client, row, actor, await loadDirectory(client));
  await markRead(client, actor.id, row);
  return detail;
}

// ── Attachments ─────────────────────────────────────────────────────────────

export type ValidatedImage = Readonly<{ bytes: Uint8Array; type: PhotoType }>;

/** Images from a multipart form (`attachments`). The type is read from the bytes, never the file name. */
export async function readAttachments(form: FormData): Promise<{ ok: true; images: ValidatedImage[] } | { ok: false; error: SupportError }> {
  const files = form.getAll("attachments").filter((value): value is File => value instanceof File && value.size > 0);
  if (files.length > MAX_ATTACHMENTS) return { ok: false, error: "tooManyFiles" };
  const images: ValidatedImage[] = [];
  for (const file of files) {
    if (file.size > PHOTO_MAX_BYTES) return { ok: false, error: "tooLarge" };
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = detectStoredImage(bytes);
    if (!type) return { ok: false, error: "invalidFile" };
    images.push({ bytes, type });
  }
  return { ok: true, images };
}

/** Uploads images and records them. On any failure, removes what it stored and throws. */
async function storeAttachments(client: Client, input: { ticketId: string; messageId: string | null; userId: string; images: readonly ValidatedImage[] }) {
  const paths: string[] = [];
  try {
    for (const [index, image] of input.images.entries()) {
      const path = `${input.ticketId}/${fileKey(`image-${index}`)}.${image.type.extension}`;
      const failed = await putFile(client, BUCKET, path, image.bytes, image.type.contentType);
      if (failed) throw new SupportStoreError("upload", failed);
      paths.push(path);
    }
    if (paths.length === 0) return;
    const { error } = await client.from("support_ticket_attachments").insert(input.images.map((image, index) => ({
      ticket_id: input.ticketId,
      message_id: input.messageId,
      uploaded_by: input.userId,
      storage_path: paths[index],
      content_type: image.type.contentType,
      size_bytes: image.bytes.byteLength,
    })));
    if (error) throw new SupportStoreError("attachmentRecord", error.code);
  } catch (error) {
    if (paths.length > 0) await client.storage.from(BUCKET).remove(paths);
    throw error;
  }
}

// ── Writes ──────────────────────────────────────────────────────────────────

export type SupportWriteResult = { ok: true; detail: SupportTicketDetail } | { ok: false; error: SupportError };

/** Creates a ticket owned by the actor, with optional images. All or nothing. */
export async function createTicket(actor: SupportActor, input: { subject: string; description: string; images: readonly ValidatedImage[] }): Promise<SupportWriteResult> {
  if (!canCreateTicket(actor)) return { ok: false, error: "forbidden" };
  const client = createSupabaseAdminClient();
  const id = syncContext()?.opId;
  // A request that stopped half way left the ticket without its images: start again from nothing.
  if (id && !(await clearUnfinished(client, "support_tickets", "created_by", id, actor.id, input.images.length))) return finishedTicket(client, actor, id);
  const { data, error } = await client
    .from("support_tickets")
    .insert({ ...(id ? { id } : {}), created_by: actor.id, subject: input.subject, description: input.description, status: "open" })
    .select(TICKET_COLUMNS)
    .single();
  if (error || !data) throw new SupportStoreError("create", error?.code);
  const row = data as TicketRow;
  try {
    await storeAttachments(client, { ticketId: row.id, messageId: null, userId: actor.id, images: input.images });
  } catch (storeError) {
    // Do not leave a ticket without the images the requester sent.
    const removed = await client.from("support_tickets").delete().eq("id", row.id);
    if (removed.error) reportSupportError("createRollback", new SupportStoreError("createRollback", removed.error.code));
    throw storeError;
  }
  await markRead(client, actor.id, row);
  return { ok: true, detail: await buildDetail(client, row, actor, await loadDirectory(client)) };
}

async function recordEvent(client: Client, entry: { ticketId: string; authorId: string; kind: "status" | "assignment"; status?: SupportStatus; assignedTo?: string | null }) {
  const { error } = await client.from("support_ticket_messages").insert({
    ticket_id: entry.ticketId,
    author_id: entry.authorId,
    kind: entry.kind,
    status: entry.kind === "status" ? entry.status : null,
    assigned_to: entry.kind === "assignment" ? (entry.assignedTo ?? null) : null,
  });
  if (error) throw new SupportStoreError("event", error.code);
}

/**
 * Moves the ticket from `from` to `to` only if it is still in `from`
 * (optimistic concurrency), and records the change on the timeline.
 * Returns false when someone else changed the status first.
 */
async function transition(client: Client, ticketId: string, actorId: string, from: SupportStatus, to: SupportStatus): Promise<boolean> {
  const finished = isFinishedStatus(to);
  const { data, error } = await client
    .from("support_tickets")
    .update({ status: to, closed_at: finished ? new Date().toISOString() : null, closed_by: finished ? actorId : null })
    .eq("id", ticketId)
    .eq("status", from)
    .select("id");
  if (error) throw new SupportStoreError("status", error.code);
  if ((data ?? []).length !== 1) return false;
  await recordEvent(client, { ticketId, authorId: actorId, kind: "status", status: to });
  return true;
}

/** Adds a reply (with optional images); may move the status (see statusAfterReply). */
export async function replyToTicket(actor: SupportActor, ticketId: string, input: { body: string; images: readonly ValidatedImage[] }): Promise<SupportWriteResult> {
  const client = createSupabaseAdminClient();
  const row = await fetchTicket(client, ticketId);
  if (!row || !canViewTicket(actor, access(row))) return { ok: false, error: "notFound" };
  if (!canReply(actor, access(row))) return { ok: false, error: "conflict" };

  const sync = syncContext();
  const replyId = sync ? derivedId(sync.opId, "reply") : undefined;
  if (replyId && !(await clearUnfinished(client, "support_ticket_messages", "author_id", replyId, actor.id, input.images.length))) return finishedTicket(client, actor, row.id);
  const { data, error } = await client
    .from("support_ticket_messages")
    .insert({ ...(replyId ? { id: replyId } : {}), ticket_id: row.id, author_id: actor.id, kind: "message", body: input.body })
    .select("id")
    .single();
  if (error || !data) throw new SupportStoreError("reply", error?.code);
  const messageId = (data as { id: string }).id;
  try {
    await storeAttachments(client, { ticketId: row.id, messageId, userId: actor.id, images: input.images });
  } catch (storeError) {
    const removed = await client.from("support_ticket_messages").delete().eq("id", messageId);
    if (removed.error) reportSupportError("replyRollback", new SupportStoreError("replyRollback", removed.error.code));
    throw storeError;
  }

  const current = access(row).status;
  const next = statusAfterReply(actor, access(row));
  // The reply is stored either way; a concurrent status change simply wins.
  if (next !== current) await transition(client, row.id, actor.id, current, next);

  const updated = (await fetchTicket(client, row.id)) ?? row;
  await markRead(client, actor.id, updated);
  return { ok: true, detail: await buildDetail(client, updated, actor, await loadDirectory(client)) };
}

/**
 * What an earlier request with the same ticket or reply left: nothing (true), all of it (false: there is nothing
 * left to do), or a row without all its images, which is removed so it can be written whole (true).
 */
async function clearUnfinished(client: Client, table: "support_tickets" | "support_ticket_messages", owner: "created_by" | "author_id", id: string, actorId: string, images: number): Promise<boolean> {
  if (!syncContext()?.replay) return true;
  const { data, error } = await client.from(table).select("id").eq("id", id).eq(owner, actorId).maybeSingle();
  if (error) throw new SupportStoreError("earlier", error.code);
  if (!data) return true;
  const stored = await client.from("support_ticket_attachments").select("id", { count: "exact", head: true }).eq(table === "support_tickets" ? "ticket_id" : "message_id", id);
  if (stored.error) throw new SupportStoreError("earlierImages", stored.error.code);
  if ((stored.count ?? 0) >= images) return false;
  const removed = await client.from(table).delete().eq("id", id).eq(owner, actorId);
  if (removed.error) throw new SupportStoreError("earlierRemove", removed.error.code);
  return true;
}

async function finishedTicket(client: Client, actor: SupportActor, id: string): Promise<SupportWriteResult> {
  const row = await fetchTicket(client, id);
  return row ? { ok: true, detail: await buildDetail(client, row, actor, await loadDirectory(client)) } : { ok: false, error: "notFound" };
}

export type TicketChange = Readonly<{ status: SupportStatus }>;

/** Changes the status, checked against the actor's rights. Tickets are not assigned (one support person). */
export async function updateTicket(actor: SupportActor, ticketId: string, change: TicketChange): Promise<SupportWriteResult> {
  const client = createSupabaseAdminClient();
  const row = await fetchTicket(client, ticketId);
  if (!row || !canViewTicket(actor, access(row))) return { ok: false, error: "notFound" };
  const directory = await loadDirectory(client);

  const current = access(row).status;
  if (!canChangeStatus(actor, access(row), change.status)) return { ok: false, error: change.status === current ? "conflict" : "forbidden" };
  if (!(await transition(client, row.id, actor.id, current, change.status))) return { ok: false, error: "conflict" };

  const updated = (await fetchTicket(client, row.id)) ?? row;
  await markRead(client, actor.id, updated);
  return { ok: true, detail: await buildDetail(client, updated, actor, directory) };
}

/**
 * Marks the given tickets read up to their current activity, for those the
 * reader may see and has not read (opening the Support page, v3 brief §6:
 * the existing per-ticket read marks). Returns how many were marked.
 */
export async function markTicketsSeen(actor: SupportActor, ticketIds: readonly string[]): Promise<number> {
  if (ticketIds.length === 0) return 0;
  const client = createSupabaseAdminClient();
  const visible = (await fetchVisibleTickets(client, actor)).filter((row) => ticketIds.includes(row.id));
  const reads = await readMarks(client, actor.id, visible.map((row) => row.id));
  const unread = visible.filter((row) => {
    const last = activity(row);
    return isUnread(actor, { createdBy: row.created_by, activityAt: last.at, activityBy: last.by }, reads.get(row.id) ?? null);
  });
  if (unread.length === 0) return 0;
  const { error } = await client.from("support_ticket_reads").upsert(
    unread.map((row) => ({ user_id: actor.id, ticket_id: row.id, last_read_at: activity(row).at })),
    { onConflict: "user_id,ticket_id" },
  );
  if (error) throw new SupportStoreError("markSeen", error.code);
  return unread.length;
}
