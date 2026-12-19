import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authorize } from "@/features/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { detectStoredImage } from "@/features/photos/model";
import { detectVoiceType } from "@/features/work/model";
import {
  ATTACHMENT_MAX_BYTES, eligibleContacts, isAttachmentKind,
  type AttachmentKind, type CommunicationContact, type CommunicationError, type CommunicationMessage,
} from "./model";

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
  if (error.code === "42501") return "forbidden";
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
};

export type MessageRow = { id: string; sender_id: string; body: string; created_at: string; attachment_kind?: string | null; attachment_path?: string | null };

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

/**
 * Stores the file under the sender's folder, then sends the message through
 * admin_communication_send_attachment with the signed-in session (which checks
 * the contact is in reach). On any failure the stored file is removed.
 */
export async function sendAttachmentMessage(senderId: string, contactId: string, caption: string, bytes: Uint8Array): Promise<{ ok: true; message: CommunicationMessage } | { ok: false; error: CommunicationError }> {
  const type = detectAttachment(bytes);
  if (!type.ok) return type;
  const storage = createSupabaseAdminClient().storage.from(ATTACHMENT_BUCKET);
  const path = `${senderId}/${randomUUID()}.${type.extension}`;
  const upload = await storage.upload(path, bytes, { contentType: type.contentType, upsert: false });
  if (upload.error) throw new CommunicationStoreError("upload", upload.error.name);
  try {
    const client = await createSupabaseServerClient();
    const { data, error } = await client.rpc("admin_communication_send_attachment", { p_contact: contactId, p_body: caption, p_path: path });
    if (error) throw new CommunicationStoreError("sendAttachment", error.code);
    const row = ((data ?? []) as MessageRow[])[0];
    if (!row) throw new CommunicationStoreError("sendAttachment", undefined);
    const { error: readError } = await client.rpc("admin_communication_mark_read", { p_contact: contactId });
    if (readError) reportCommunicationError("markRead", new CommunicationStoreError("markRead", readError.code));
    const [message] = await toMessages([row]);
    return { ok: true, message };
  } catch (error) {
    const removed = await storage.remove([path]);
    if (removed.error) reportCommunicationError("cleanup", new CommunicationStoreError("cleanup", removed.error.name));
    throw error;
  }
}

async function fetchContacts(client: SupabaseClient): Promise<CommunicationContact[]> {
  const { data, error } = await client.rpc("admin_communication_contacts");
  if (error) throw new CommunicationStoreError("contacts", error.code);
  return eligibleContacts((data ?? []) as ContactRow[]).map((row) => ({
    id: row.id,
    name: row.full_name,
    username: row.username,
    role: row.role,
    lastMessage: row.last_message_body,
    lastMessageAt: row.last_message_at,
    lastMessageMine: row.last_message_mine === true,
    lastMessageKind: isAttachmentKind(row.last_message_kind) ? row.last_message_kind : null,
  }));
}

export type CommunicationsData = Readonly<{ currentUserId: string; contacts: CommunicationContact[] }>;

/** Eligible contacts with their latest message. Authorizes `communications:manage` itself. */
export async function loadCommunications(): Promise<{ ok: true; data: CommunicationsData } | { ok: false; reason: CommunicationLoadFailure }> {
  const auth = await authorize("communications:manage");
  if (!auth.ok) return { ok: false, reason: "forbidden" };
  // Conversations are read with the signed-in session (the database checks auth.uid()),
  // so while viewing another account they would be the viewer's own: not shown.
  if (auth.user.viewedBy) return { ok: false, reason: "viewOnly" };
  try {
    const contacts = await fetchContacts(await createSupabaseServerClient());
    return { ok: true, data: { currentUserId: auth.user.id, contacts } };
  } catch (error) {
    reportCommunicationError("contacts", error);
    return { ok: false, reason: communicationFailureReason(error) };
  }
}
