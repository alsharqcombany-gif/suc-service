import type { CommunicationContact, SendResult, ThreadResult, ThreadUpdate } from "@/features/communications/model";

/** Browser side of the `/api/communications` routes. Failures come back as results, never as exceptions. */

const post = (path: string, body: unknown) => fetch(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function asResult<T extends { ok: true }>(data: unknown): T | { ok: false; error: "failed" | "forbidden" | "invalid" } {
  const result = data as T | { ok: false; error?: string } | null;
  if (result?.ok === true) return result;
  const error = result?.ok === false ? result.error : undefined;
  return { ok: false, error: error === "forbidden" || error === "invalid" ? error : "failed" };
}

export async function loadThread(contactId: string): Promise<ThreadResult> {
  try {
    const response = await post("/api/communications/thread", { contactId });
    return asResult<Extract<ThreadResult, { ok: true }>>(await response.json());
  } catch {
    return { ok: false, error: "failed" };
  }
}

/** What changed since the newest message shown (`after`). */
export async function loadThreadSince(contactId: string, after: string): Promise<ThreadUpdate> {
  try {
    const response = await post("/api/communications/thread", { contactId, after });
    return asResult<Extract<ThreadUpdate, { ok: true }>>(await response.json());
  } catch {
    return { ok: false, error: "failed" };
  }
}

export async function sendTextTo(contactId: string, body: string, replyTo: string | null): Promise<SendResult> {
  try {
    const response = await post("/api/communications/text", { contactId, body, replyTo });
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
