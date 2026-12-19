"use server";

import { authorize } from "@/features/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isContactId, parseMessageBody, type CommunicationError, type CommunicationMessage } from "./model";
import { CommunicationStoreError, errorFromStore, reportCommunicationError, toMessages, type MessageRow } from "./server";

export type ThreadResult = Readonly<{ ok: true; messages: CommunicationMessage[] } | { ok: false; error: CommunicationError }>;
export type SendResult = Readonly<{ ok: true; message: CommunicationMessage } | { ok: false; error: CommunicationError }>;

/** Marks the caller's conversation with the contact read (clears its "new message" notification). Never fails the caller. */
async function markRead(client: Awaited<ReturnType<typeof createSupabaseServerClient>>, contactId: string) {
  const { error } = await client.rpc("admin_communication_mark_read", { p_contact: contactId });
  if (error) reportCommunicationError("markRead", new CommunicationStoreError("markRead", error.code));
}

/**
 * Messages with one contact. The contact must be in the caller's reach (see
 * COMMUNICATION_CONTACT_ROLES in ./model); the database function checks this.
 */
export async function loadCommunicationThread(contactId: unknown): Promise<ThreadResult> {
  const auth = await authorize("communications:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  if (!isContactId(contactId) || contactId === auth.user.id) return { ok: false, error: "forbidden" };
  try {
    const client = await createSupabaseServerClient();
    const { data, error } = await client.rpc("admin_communication_messages", { p_contact: contactId });
    if (error) throw new CommunicationStoreError("messages", error.code);
    await markRead(client, contactId);
    return { ok: true, messages: await toMessages((data ?? []) as MessageRow[]) };
  } catch (error) {
    reportCommunicationError("messages", error);
    return { ok: false, error: errorFromStore(error) };
  }
}

/** Sends a message to an eligible contact, starting the conversation on the first one. */
export async function sendCommunicationMessage(contactId: unknown, body: unknown): Promise<SendResult> {
  const auth = await authorize("communications:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  if (!isContactId(contactId) || contactId === auth.user.id) return { ok: false, error: "forbidden" };
  const text = parseMessageBody(body);
  if (text === null) return { ok: false, error: "invalid" };
  try {
    const client = await createSupabaseServerClient();
    const { data, error } = await client.rpc("admin_communication_send", { p_contact: contactId, p_body: text });
    if (error) throw new CommunicationStoreError("send", error.code);
    const row = ((data ?? []) as MessageRow[])[0];
    if (!row) throw new CommunicationStoreError("send", undefined);
    await markRead(client, contactId);
    return { ok: true, message: { id: row.id, senderId: row.sender_id, body: row.body, createdAt: row.created_at, attachment: null } };
  } catch (error) {
    reportCommunicationError("send", error);
    return { ok: false, error: errorFromStore(error) };
  }
}
