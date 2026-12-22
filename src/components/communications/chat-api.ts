import type { ChatPin, ChatRef, CommunicationContact, CommunicationGroup, SendResult, ThreadResult, ThreadUpdate } from "@/features/communications/model";

/** Browser side of the `/api/communications` routes. Failures come back as results, never as exceptions. */

const post = (path: string, body: unknown) => fetch(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function asResult<T extends { ok: true }>(data: unknown): T | { ok: false; error: "failed" | "forbidden" | "invalid" } {
  const result = data as T | { ok: false; error?: string } | null;
  if (result?.ok === true) return result;
  const error = result?.ok === false ? result.error : undefined;
  return { ok: false, error: error === "forbidden" || error === "invalid" ? error : "failed" };
}

/** The conversation's address for the routes: `contactId`, or `groupId` for a group. */
const target = (chat: ChatRef) => (chat.kind === "group" ? { groupId: chat.id } : { contactId: chat.id });

export async function loadThread(chat: ChatRef): Promise<ThreadResult> {
  try {
    const response = await post("/api/communications/thread", target(chat));
    return asResult<Extract<ThreadResult, { ok: true }>>(await response.json());
  } catch {
    return { ok: false, error: "failed" };
  }
}

/** What changed since the newest message shown (`after`). */
export async function loadThreadSince(chat: ChatRef, after: string): Promise<ThreadUpdate> {
  try {
    const response = await post("/api/communications/thread", { ...target(chat), after });
    return asResult<Extract<ThreadUpdate, { ok: true }>>(await response.json());
  } catch {
    return { ok: false, error: "failed" };
  }
}

export async function sendTextTo(chat: ChatRef, body: string, replyTo: string | null): Promise<SendResult> {
  try {
    const response = await post("/api/communications/text", { ...target(chat), body, replyTo });
    return asResult<Extract<SendResult, { ok: true }>>(await response.json());
  } catch {
    return { ok: false, error: "failed" };
  }
}

/** The whole list, or only one contact. */
export async function loadContacts(contactId?: string): Promise<CommunicationContact[] | null> {
  try {
    const response = await fetch(`/api/communications/contacts${contactId ? `?id=${contactId}` : ""}`, { cache: "no-store", credentials: "same-origin" });
    return response.ok ? ((await response.json()) as { contacts: CommunicationContact[] | null }).contacts : null;
  } catch {
    return null;
  }
}

/** The whole contact list and the reader's pinned chats, in one read. */
export async function loadContactList(): Promise<{ contacts: CommunicationContact[]; pins: ChatPin[] | null } | null> {
  try {
    const response = await fetch("/api/communications/contacts", { cache: "no-store", credentials: "same-origin" });
    if (!response.ok) return null;
    const body = (await response.json()) as { contacts: CommunicationContact[] | null; pins: ChatPin[] | null };
    return body.contacts ? { contacts: body.contacts, pins: body.pins } : null;
  } catch {
    return null;
  }
}

/** The groups again (`closed`: those an Admin closed, for the Archived section). */
export async function loadGroups(closed = false): Promise<CommunicationGroup[] | null> {
  try {
    const response = await fetch(`/api/communications/contacts?only=${closed ? "closedGroups" : "groups"}`, { cache: "no-store", credentials: "same-origin" });
    return response.ok ? ((await response.json()) as { groups: CommunicationGroup[] | null }).groups : null;
  } catch {
    return null;
  }
}
