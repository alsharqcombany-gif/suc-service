/** Personal notes ("Add note" beside "New task", user request 2026-12-20): written by a person, seen only by them. */
export const NOTE_BODY_MAX = 1000;
/** Own notes listed under the form, newest first. */
export const RECENT_NOTES = 10;

export type PersonalNote = Readonly<{ id: string; body: string; createdAt: string }>;
export type NoteError = "invalid" | "forbidden" | "failed";

/** A note's text: trimmed, 1–1000 characters; null when invalid. */
export function parsePersonalNote(value: unknown): string | null {
  const body = typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "";
  // Counted in characters like the database's CHECK, not UTF-16 units.
  const length = [...body].length;
  return length >= 1 && length <= NOTE_BODY_MAX ? body : null;
}
