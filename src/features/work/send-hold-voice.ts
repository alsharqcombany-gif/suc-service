import type { HoldError } from "./holds";
import { VOICE_MAX_BYTES } from "./model";

/** Browser: sends a hold whose reason has a recording (`POST /api/task-holds`); same answer as the Server Actions. */
export async function sendHoldWithVoice(kind: "work" | "assigned", id: string, reason: string, openEnded: boolean, voice: Blob): Promise<{ ok: true; outcome: "granted" | "requested" } | { ok: false; error: HoldError }> {
  if (voice.size > VOICE_MAX_BYTES) return { ok: false, error: "voice" };
  const data = new FormData();
  data.set("id", id);
  data.set("reason", reason);
  data.set("openEnded", openEnded ? "1" : "0");
  data.set("voice", voice, "voice");
  const response = await fetch(`/api/task-holds?kind=${kind}`, { method: "POST", body: data, credentials: "same-origin" });
  const body = (await response.json().catch(() => ({}))) as { outcome?: "granted" | "requested"; error?: HoldError };
  return response.ok && body.outcome ? { ok: true, outcome: body.outcome } : { ok: false, error: body.error ?? "failed" };
}
