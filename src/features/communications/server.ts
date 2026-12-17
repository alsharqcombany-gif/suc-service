import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authorize } from "@/features/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { eligibleContacts, type CommunicationContact, type CommunicationMessage } from "./model";

/**
 * Communications data access. Queries run with the signed-in user's session
 * (never the secret key) through the SECURITY DEFINER functions in
 * supabase/migrations/20261206090000_admin_communications.sql (callers and
 * reach widened by 20261206150000, 20261215090000 and 20261217130000), which
 * check the caller's role and that the contact is in the caller's reach.
 */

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
};

type MessageRow = { id: string; sender_id: string; body: string; created_at: string };

export function toMessage(row: MessageRow): CommunicationMessage {
  return { id: row.id, senderId: row.sender_id, body: row.body, createdAt: row.created_at };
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
