import "server-only";
import { worksInMaintenance } from "@/features/controls/model";
import { loadControls } from "@/features/controls/server";
import { fileKey, putFile, syncContext } from "@/features/offline/context";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authorize } from "@/features/auth/session";
import { reportAvatarError } from "@/features/avatars/server";
import { avatarUrlOf } from "@/features/avatars/model";
import { loadAccounts } from "@/features/auth/account-directory";
import { serverBranchId } from "@/features/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { detectStoredImage } from "@/features/photos/model";
import { detectVoiceType } from "@/features/work/model";
import {
  ATTACHMENT_MAX_BYTES, eligibleContacts, isAttachmentKind, isGroupEvent, openingContacts,
  type AttachmentKind, type ChatPin, type ChatRef, type CommunicationContact, type CommunicationError, type CommunicationGroup, type CommunicationMessage, type ContactDirectory,
} from "./model";
import { fetchGroups, fetchPins } from "./groups";

/**
 * Communications data access. Queries run with the signed-in user's session
 * (never the secret key) through the SECURITY DEFINER functions in
 * supabase/migrations/20261206090000_admin_communications.sql (callers and
 * reach widened by 20261206150000, 20261215090000 and 20261217130000), which
 * check the caller's role and that the contact is in the caller's reach.
 *
 * Images and voice recordings (20261217140000) are stored by the server with
 * the secret key in the private bucket `communication-attachments`, only after
 * the caller passed `communications:manage` and the bytes were checked; the
 * database then attaches the file only if it sits in the caller's own folder.
 * They are read through short-lived signed URLs for paths that
 * admin_communication_messages returned, i.e. that the caller may see.
 */

const ATTACHMENT_BUCKET = "communication-attachments";
/** Long enough to listen to or look at a conversation; the open thread re-signs before this runs out. */
export const ATTACHMENT_URL_SECONDS = 3600;

export type CommunicationLoadFailure = "forbidden" | "notConfigured" | "unavailable" | "viewOnly";

const MISSING_SCHEMA_CODES = new Set(["PGRST205", "PGRST202", "42P01", "42883"]);

export class CommunicationStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    // Codes only: PostgREST messages may echo submitted values.
    super(`communications ${operation} failed (${code ?? "unknown"})`);
    this.name = "CommunicationStoreError";
    this.code = code;
  }
}

export function communicationFailureReason(error: unknown): CommunicationLoadFailure {
  if (error instanceof CommunicationStoreError && error.code === "42501") return "forbidden";
  if (error instanceof CommunicationStoreError && error.code !== undefined && MISSING_SCHEMA_CODES.has(error.code)) return "notConfigured";
  return "unavailable";
}

/** What the caller is told about a failed read or send. */
export function errorFromStore(error: unknown): CommunicationError {
  if (!(error instanceof CommunicationStoreError)) return "failed";
  // The Developer closed the messages (migration 20261228210000).
  if (error.code === "SUC01") return "messagesClosed";
  // 55000: the group was closed meanwhile (read-only).
  if (error.code === "42501" || error.code === "55000") return "forbidden";
  // 23505: the stored file is already attached to a message (cannot happen for a fresh upload).
  if (error.code === "23514" || error.code === "22P02" || error.code === "23505") return "invalid";
  return "failed";
}

/** Structured, payload-free error line (never logs message text). */
export function reportCommunicationError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `communications:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type ContactRow = {
  id: string;
  full_name: string | null;
  username: string | null;
  role: string | null;
  last_message_body: string | null;
  last_message_at: string | null;
  last_message_mine: boolean | null;
  last_message_kind?: string | null;
  /** Absent until migration 20261221180000 is applied. */
  unread_count?: number;
  /** Absent until migration 20261223100000 is applied. */
  last_message_deleted?: boolean;
  archived?: boolean;
};

export type MessageRow = {
  id: string; sender_id: string; body: string; created_at: string; attachment_kind?: string | null; attachment_path?: string | null;
  forwarded?: boolean; read?: boolean; reply_id?: string | null; reply_sender_id?: string | null; reply_body?: string | null; reply_kind?: string | null;
  edited?: boolean; deleted?: boolean; event?: string | null; event_target?: string | null;
};

/** Messages with signed URLs for their attachments (one storage call). A failed signing shows the message without its file. */
export async function toMessages(rows: readonly MessageRow[]): Promise<CommunicationMessage[]> {
  const paths = rows.flatMap((row) => (row.attachment_path && isAttachmentKind(row.attachment_kind) ? [row.attachment_path] : []));
  const urls = new Map<string, string>();
  if (paths.length > 0) {
    const signed = await createSupabaseAdminClient().storage.from(ATTACHMENT_BUCKET).createSignedUrls(paths, ATTACHMENT_URL_SECONDS);
    if (signed.error) reportCommunicationError("sign", new CommunicationStoreError("sign", signed.error.name));
    for (const entry of signed.data ?? []) if (entry.path && entry.signedUrl) urls.set(entry.path, entry.signedUrl);
  }
  return rows.map((row) => ({
    id: row.id,
    senderId: row.sender_id,
    body: row.body,
    createdAt: row.created_at,
    attachment: row.attachment_path && isAttachmentKind(row.attachment_kind)
      ? { kind: row.attachment_kind, url: urls.get(row.attachment_path) ?? null }
      : null,
    forwarded: row.forwarded === true,
    read: row.read === true,
    replyTo: row.reply_id && row.reply_sender_id
      ? { id: row.reply_id, senderId: row.reply_sender_id, body: row.reply_body ?? "", kind: isAttachmentKind(row.reply_kind) ? row.reply_kind : null }
      : null,
    edited: row.edited === true,
    deleted: row.deleted === true,
    event: isGroupEvent(row.event) ? row.event : null,
    eventTarget: row.event_target ?? null,
  }));
}

/** The attachment's type, read from its bytes (never the file name or the browser's claim), or an error. */
export function detectAttachment(bytes: Uint8Array): { ok: true; kind: AttachmentKind; contentType: string; extension: string } | { ok: false; error: CommunicationError } {
  if (bytes.byteLength === 0) return { ok: false, error: "invalid" };
  if (bytes.byteLength > ATTACHMENT_MAX_BYTES) return { ok: false, error: "tooLarge" };
  const image = detectStoredImage(bytes);
  if (image) return { ok: true, kind: "image", contentType: image.contentType, extension: image.extension };
  const voice = detectVoiceType(bytes);
  if (voice) return { ok: true, kind: "voice", contentType: voice.contentType, extension: voice.extension };
  return { ok: false, error: "invalid" };
}

type SendOptions = Readonly<{ replyTo?: string | null; forwarded?: boolean }>;

/** Only what is used: a plain message also works before migration 20261221180000. */
function sendArguments({ replyTo, forwarded }: SendOptions) {
  return { ...(replyTo ? { p_reply_to: replyTo } : {}), ...(forwarded ? { p_forwarded: true } : {}) };
}

/** Sends text with the signed-in session (the database checks the contact is in reach). */
export async function sendTextMessage(client: SupabaseClient, contactId: string, body: string, options: SendOptions = {}): Promise<CommunicationMessage> {
  const { data, error } = await client.rpc("admin_communication_send", { p_contact: contactId, p_body: body, ...sendArguments(options) });
  if (error) throw new CommunicationStoreError("send", error.code);
  const row = ((data ?? []) as MessageRow[])[0];
  if (!row) throw new CommunicationStoreError("send", undefined);
  const [message] = await toMessages([{ ...row, forwarded: options.forwarded }]);
  return message;
}

/** Sends a file already stored at `path` in the sender's folder, to a contact or a group; on failure the file is removed. */
async function sendStoredAttachment(client: SupabaseClient, chat: ChatRef, caption: string, path: string, options: SendOptions): Promise<CommunicationMessage> {
  try {
    const { data, error } = chat.kind === "group"
      ? await client.rpc("chat_group_send_attachment", { p_group: chat.id, p_body: caption, p_path: path, ...sendArguments(options) })
      : await client.rpc("admin_communication_send_attachment", { p_contact: chat.id, p_body: caption, p_path: path, ...sendArguments(options) });
    if (error) throw new CommunicationStoreError("sendAttachment", error.code);
    const row = chat.kind === "group" ? (data as MessageRow | null) : ((data ?? []) as MessageRow[])[0];
    if (!row) throw new CommunicationStoreError("sendAttachment", undefined);
    const [message] = await toMessages([{ ...row, forwarded: options.forwarded }]);
    return message;
  } catch (error) {
    const removed = await createSupabaseAdminClient().storage.from(ATTACHMENT_BUCKET).remove([path]);
    if (removed.error) reportCommunicationError("cleanup", new CommunicationStoreError("cleanup", removed.error.name));
    throw error;
  }
}

/** The messages of a conversation the sender can open (a group only while a member), as read for them. */
async function readSourceMessages(client: SupabaseClient, from: ChatRef): Promise<MessageRow[]> {
  if (from.kind === "group") {
    const { data, error } = await client.rpc("chat_group_messages", { p_group: from.id });
    if (error) throw new CommunicationStoreError("groupMessages", error.code);
    const result = data as { status: string; messages?: MessageRow[] } | null;
    return result?.status === "ok" ? result.messages ?? [] : [];
  }
  const { data, error } = await client.rpc("admin_communication_messages", { p_contact: from.id });
  if (error) throw new CommunicationStoreError("messages", error.code);
  return (data ?? []) as MessageRow[];
}

/**
 * Forwards a message to other contacts. The original is read with the sender's
 * own session, so it must be in a conversation they can open; its file is
 * copied, so each message keeps a file of its own. One contact failing does not
 * stop the others: the ones that were sent are returned.
 */
export async function forwardToContacts(senderId: string, from: ChatRef, messageId: string, targets: readonly string[]): Promise<{ contactId: string; message: CommunicationMessage }[] | null> {
  const client = await createSupabaseServerClient();
  const original = (await readSourceMessages(client, from)).find((row) => row.id === messageId);
  // A deleted message or a group's system line is not forwarded.
  if (!original || original.deleted || original.event) return null;

  const results = await Promise.all(targets.map(async (contactId) => {
    try {
      const source = original.attachment_path;
      if (!source) return { contactId, message: await sendTextMessage(client, contactId, original.body, { forwarded: true }) };
      const path = `${senderId}/${randomUUID()}.${source.slice(source.lastIndexOf(".") + 1)}`;
      const copy = await createSupabaseAdminClient().storage.from(ATTACHMENT_BUCKET).copy(source, path);
      if (copy.error) throw new CommunicationStoreError("copy", copy.error.name);
      return { contactId, message: await sendStoredAttachment(client, { kind: "direct", id: contactId }, original.body, path, { forwarded: true }) };
    } catch (failure) {
      reportCommunicationError("forward", failure);
      return null;
    }
  }));
  return results.filter((result) => result !== null);
}

/**
 * Stores the file under the sender's folder, then sends the message through
 * admin_communication_send_attachment with the signed-in session (which checks
 * the contact is in reach). On any failure the stored file is removed.
 */
export async function sendAttachmentMessage(senderId: string, chat: ChatRef, caption: string, bytes: Uint8Array, replyTo: string | null = null): Promise<{ ok: true; message: CommunicationMessage } | { ok: false; error: CommunicationError }> {
  const type = detectAttachment(bytes);
  if (!type.ok) return type;
  const admin = createSupabaseAdminClient();
  const path = `${senderId}/${fileKey()}.${type.extension}`;
  if (syncContext()?.replay) {
    // Sent by an earlier request whose answer was lost.
    const earlier = await admin.from("messages").select("id,sender_id,body,created_at,attachment_kind,attachment_path").eq("sender_id", senderId).eq("attachment_path", path).limit(1);
    if (earlier.error) throw new CommunicationStoreError("earlier", earlier.error.code);
    const found = (earlier.data ?? [])[0] as MessageRow | undefined;
    if (found) return { ok: true, message: (await toMessages([found]))[0] };
  }
  const failed = await putFile(admin, ATTACHMENT_BUCKET, path, bytes, type.contentType);
  if (failed) throw new CommunicationStoreError("upload", failed);
  const client = await createSupabaseServerClient();
  const message = await sendStoredAttachment(client, chat, type.kind === "voice" ? "" : caption, path, { replyTo });
  const { error: readError } = await markChatRead(client, chat);
  if (readError) reportCommunicationError("markRead", new CommunicationStoreError("markRead", readError.code));
  return { ok: true, message };
}

/** Marks the caller's conversation (direct or group) read. */
export function markChatRead(client: SupabaseClient, chat: ChatRef) {
  return chat.kind === "group" ? client.rpc("chat_group_mark_read", { p_group: chat.id }) : client.rpc("admin_communication_mark_read", { p_contact: chat.id });
}

type ContactDetails = Readonly<{ avatarUrl: string | null; branchId: string | null; branchName: string | null }>;

/** Picture and branch per contact, read with the service role only for ids the database already returned. Decorative: a failure gives none. */
async function loadContactDetails(ids: readonly string[]): Promise<ReadonlyMap<string, ContactDetails>> {
  if (ids.length === 0) return new Map();
  try {
    const admin = createSupabaseAdminClient();
    const accounts = await loadAccounts(admin, { ids });
    const branchIds = [...new Set(accounts.map((account) => serverBranchId(account.app_metadata)).filter((id): id is string => id !== null))];
    const names = new Map<string, string>();
    if (branchIds.length > 0) {
      const { data, error } = await admin.from("branches").select("id,name").in("id", branchIds);
      if (error) throw new Error(`branches read failed (${error.code})`);
      for (const row of (data ?? []) as { id: string; name: string }[]) names.set(row.id.toLowerCase(), row.name);
    }
    return new Map(accounts.map((account) => {
      const branchId = serverBranchId(account.app_metadata);
      return [account.id, { avatarUrl: avatarUrlOf(account), branchId, branchName: branchId ? names.get(branchId) ?? null : null }] as const;
    }));
  } catch (error) {
    reportAvatarError("contacts", error);
    return new Map();
  }
}

/** Every contact in reach, or just `contactId` (after a message in that conversation; without its picture, which the list already shows). */
async function fetchContacts(client: SupabaseClient, contactId?: string): Promise<Pick<CommunicationsData, "contacts" | "threadFeatures">> {
  const one = contactId ? await client.rpc("admin_communication_contact", { p_contact: contactId }) : null;
  // Not there before migration 20261221210000: the whole list then.
  const { data, error } = one && one.error?.code !== "PGRST202" ? one : await client.rpc("admin_communication_contacts");
  if (error) throw new CommunicationStoreError("contacts", error.code);
  const rows = eligibleContacts((data ?? []) as ContactRow[]);
  // Only for the contacts the database said are in the caller's reach.
  const details = contactId ? new Map<string, ContactDetails>() : await loadContactDetails(rows.map((row) => row.id));
  const contacts = rows.map((row) => ({
    id: row.id,
    name: row.full_name,
    username: row.username,
    avatarUrl: details.get(row.id)?.avatarUrl ?? null,
    branchId: details.get(row.id)?.branchId ?? null,
    branchName: details.get(row.id)?.branchName ?? null,
    role: row.role,
    lastMessage: row.last_message_body,
    lastMessageAt: row.last_message_at,
    lastMessageMine: row.last_message_mine === true,
    lastMessageKind: isAttachmentKind(row.last_message_kind) ? row.last_message_kind : null,
    unreadCount: row.unread_count ?? 0,
    lastMessageDeleted: row.last_message_deleted === true,
    archived: row.archived === true,
  }));
  return { contacts, threadFeatures: rows.length > 0 && rows[0].unread_count !== undefined };
}

export type CommunicationsData = Readonly<{
  currentUserId: string;
  contacts: CommunicationContact[];
  /** Set when `contacts` is only the opening part of the list (see `openingContacts`). */
  directory?: ContactDirectory | null;
  /** The caller's groups (and, for an Admin, the open groups it may join). */
  groups: CommunicationGroup[];
  /** The reader's pinned chats (2026-12-22); read with the whole list only. */
  pins?: ChatPin[];
  /** May make and manage groups and moderate messages (the database checks the same). */
  isAdmin: boolean;
  /** The Developer closed the messages: the reader may read and not send (Admin and Developer still may). */
  messagesClosed?: boolean;
  /** Replies, forwarding, and read ticks are available (migration 20261221180000 is applied). */
  threadFeatures: boolean;
}>;

/**
 * What to read: everything; the part a page opens with (`opening`, always with the contact `keep`);
 * one contact (`contactId`, after a message in that conversation); only the groups;
 * or only the groups an Admin closed (the Archived section, read when opened).
 */
export type CommunicationsScope = Readonly<{ contactId?: string; only?: "groups" | "closedGroups"; opening?: boolean; keep?: string }>;

/** Eligible contacts (or one of them) with their latest message, and the groups. Authorizes `communications:manage` itself. */
export async function loadCommunications(scope: CommunicationsScope = {}): Promise<{ ok: true; data: CommunicationsData } | { ok: false; reason: CommunicationLoadFailure }> {
  const auth = await authorize("communications:manage");
  if (!auth.ok) return { ok: false, reason: "forbidden" };
  // Conversations are read with the signed-in session (the database checks auth.uid()),
  // so while viewing another account they would be the viewer's own: not shown.
  if (auth.user.viewedBy) return { ok: false, reason: "viewOnly" };
  try {
    const client = await createSupabaseServerClient();
    const base = { currentUserId: auth.user.id, isAdmin: auth.user.role === "admin", messagesClosed: !worksInMaintenance(auth.user.role) && !(await loadControls()).messages };
    if (scope.only) {
      return { ok: true, data: { ...base, contacts: [], threadFeatures: true, groups: await fetchGroups(client, scope.only === "closedGroups") } };
    }
    const [direct, groups, pins] = await Promise.all([
      fetchContacts(client, scope.contactId),
      scope.contactId ? Promise.resolve([]) : fetchGroups(client),
      // A failure leaves the list unpinned rather than unread (logged).
      scope.contactId ? Promise.resolve(undefined) : fetchPins(client).catch((error: unknown) => { reportCommunicationError("pins", error); return []; }),
    ]);
    if (scope.opening) {
      // Also who wrote last in each group (the list names them) and the pinned people.
      const keep = [scope.keep, ...groups.map((group) => group.lastMessageSenderId), ...(pins ?? []).map((pin) => pin.chatId)];
      return { ok: true, data: { ...base, ...direct, ...openingContacts(direct.contacts, new Set(keep.filter((id) => typeof id === "string"))), groups, pins } };
    }
    return { ok: true, data: { ...base, ...direct, groups, pins } };
  } catch (error) {
    reportCommunicationError("contacts", error);
    return { ok: false, reason: communicationFailureReason(error) };
  }
}
