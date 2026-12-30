import type { MyTripActionResult } from "./start";

/** Starts the person's own trip with a recorded reason: a recording is larger than a Server Action accepts. */
export async function startTripWithVoice(input: Readonly<Record<string, unknown>>, voice: Blob): Promise<MyTripActionResult> {
  const form = new FormData();
  form.set("input", JSON.stringify(input));
  form.set("voice", voice, "voice");
  const response = await fetch("/api/trips/start", { method: "POST", body: form });
  const answer = await response.json().catch(() => null) as MyTripActionResult | null;
  return answer && typeof answer.ok === "boolean" ? answer : { ok: false, error: response.status === 401 || response.status === 403 ? "forbidden" : "failed" };
}
