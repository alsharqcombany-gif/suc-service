"use server";

import { authorize } from "@/features/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { parsePersonalNote, RECENT_NOTES, type NoteError, type PersonalNote } from "./model";

/**
 * The caller's own notes (`personal_notes`, migration 20261220150000): for whoever may start
 * tasks (`work:submit`). Every query is scoped to the session's account, never a request value.
 */

function report(operation: string, code: string | undefined) {
  console.error(JSON.stringify({ level: "error", source: `notes:${operation}`, code: code ?? "unknown" }));
}

type NoteRow = { id: string; body: string; created_at: string };
const toNote = (row: NoteRow): PersonalNote => ({ id: row.id, body: row.body, createdAt: row.created_at });

export async function loadMyNotes(): Promise<{ ok: true; notes: PersonalNote[] } | { ok: false }> {
  const auth = await authorize("work:submit", { readOnly: true, duringTask: true });
  if (!auth.ok) return { ok: false };
  const { data, error } = await createSupabaseAdminClient().from("personal_notes").select("id,body,created_at").eq("author_id", auth.user.id).order("created_at", { ascending: false }).limit(RECENT_NOTES);
  if (error) {
    report("list", error.code);
    return { ok: false };
  }
  return { ok: true, notes: ((data ?? []) as NoteRow[]).map(toNote) };
}

export async function saveMyNote(body: unknown): Promise<{ ok: true; note: PersonalNote } | { ok: false; error: NoteError }> {
  const text = parsePersonalNote(body);
  if (text === null) return { ok: false, error: "invalid" };
  const auth = await authorize("work:submit", { duringTask: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  const { data, error } = await createSupabaseAdminClient().from("personal_notes").insert({ author_id: auth.user.id, body: text }).select("id,body,created_at").single();
  if (error || !data) {
    report("save", error?.code);
    return { ok: false, error: "failed" };
  }
  return { ok: true, note: toNote(data as NoteRow) };
}
