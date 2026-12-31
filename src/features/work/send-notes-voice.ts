import type { WorkError } from "./model";

/** Browser: stores the recorded notes of the person's own task in progress, or deletes them (null). */
export async function sendNotesVoice(reportId: string, recording: Blob | null): Promise<{ ok: true; url: string | null } | { ok: false; error: WorkError }> {
  const data = new FormData();
  if (recording) data.set("voice", recording, "voice");
  try {
    const response = await fetch(`/api/work-reports/${reportId}/notes-voice`, { method: recording ? "POST" : "DELETE", body: recording ? data : undefined, credentials: "same-origin" });
    const body = (await response.json().catch(() => ({}))) as { error?: WorkError; url?: string | null };
    return response.ok ? { ok: true, url: body.url ?? null } : { ok: false, error: body.error ?? "failed" };
  } catch {
    return { ok: false, error: "failed" };
  }
}
