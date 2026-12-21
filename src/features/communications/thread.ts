import "server-only";
import { after } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isContactId, parseMessageBody, type SendResult, type ThreadResult, type ThreadUpdate } from "./model";
import { CommunicationStoreError, errorFromStore, reportCommunicationError, sendTextMessage, toMessages, type MessageRow } from "./server";

/**
 * Reading and sending in one conversation, for the route handlers under
 * `/api/communications` (which authorize `communications:manage` first). Routes
 * rather than Server Actions: a tab runs its actions one at a time, so a
 * message waited behind background reads (user report 2026-12-21).
 */

type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;

/** Marks the caller's conversation with the contact read (clears its "new message" notification). Never fails the caller. */
async function markRead(client: Client, contactId: string) {
  const { error } = await client.rpc("admin_communication_mark_read", { p_contact: contactId });
  if (error) reportCommunicationError("markRead", new CommunicationStoreError("markRead", error.code));
}

/**
 * Messages with one contact, read by opening them. The contact must be in the
 * caller's reach (see COMMUNICATION_CONTACT_ROLES in ./model); the database
 * function checks this.
 */
export async function readThread(userId: string, contactId: unknown): Promise<ThreadResult> {
  if (!isContactId(contactId) || contactId === userId) return { ok: false, error: "forbidden" };
  try {
    const client = await createSupabaseServerClient();
    const { data, error } = await client.rpc("admin_communication_messages", { p_contact: contactId });
    if (error) throw new CommunicationStoreError("messages", error.code);
    const [messages] = await Promise.all([toMessages((data ?? []) as MessageRow[]), markRead(client, contactId)]);
    return { ok: true, messages };
  } catch (error) {
    reportCommunicationError("messages", error);
    return { ok: false, error: errorFromStore(error) };
  }
}

/**
 * What changed in a conversation already shown: messages after `after` (the
 * time of the newest one shown) and how far the contact has read. Null when the
 * database cannot tell (migration 20261221210000 not applied): the caller then
 * reads the whole thread.
 */
export async function readThreadSince(userId: string, contactId: unknown, after: unknown): Promise<ThreadUpdate> {
  if (!isContactId(contactId) || contactId === userId) return { ok: false, error: "forbidden" };
  if (typeof after !== "string" || Number.isNaN(Date.parse(after))) return { ok: false, error: "invalid" };
  try {
    const client = await createSupabaseServerClient();
    const { data, error } = await client.rpc("admin_communication_thread_since", { p_contact: contactId, p_after: after });
    if (error?.code === "PGRST202") return { ok: true, update: null };
    if (error) throw new CommunicationStoreError("threadSince", error.code);
    const row = data as { contact_read_at: string | null; messages: MessageRow[] };
    const [messages] = await Promise.all([
      toMessages(row.messages),
      // Shown to the reader now, so read. Nothing from the contact: nothing to mark.
      row.messages.some((message) => message.sender_id !== userId) ? markRead(client, contactId) : undefined,
    ]);
    return { ok: true, update: { messages, contactReadAt: row.contact_read_at } };
  } catch (error) {
    reportCommunicationError("threadSince", error);
    return { ok: false, error: errorFromStore(error) };
  }
}

/** Sends a message to an eligible contact, starting the conversation on the first one. `replyTo`: the message it answers. */
export async function sendText(userId: string, contactId: unknown, body: unknown, replyTo: unknown = null): Promise<SendResult> {
  if (!isContactId(contactId) || contactId === userId) return { ok: false, error: "forbidden" };
  const text = parseMessageBody(body);
  if (text === null || (replyTo !== null && !isContactId(replyTo))) return { ok: false, error: "invalid" };
  try {
    const client = await createSupabaseServerClient();
    const message = await sendTextMessage(client, contactId, text, { replyTo });
    // The sender does not wait for it.
    after(() => markRead(client, contactId).catch((error: unknown) => reportCommunicationError("markRead", error)));
    return { ok: true, message };
  } catch (error) {
    reportCommunicationError("send", error);
    return { ok: false, error: errorFromStore(error) };
  }
}
