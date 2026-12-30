import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { startTripOf, type MyTripActionResult } from "@/features/trips/start";
import { VOICE_MAX_BYTES } from "@/features/work/model";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const answer = (result: MyTripActionResult, status: number) => NextResponse.json(result, { status, headers: { "Cache-Control": "private, no-store" } });
const refuse = (error: Extract<MyTripActionResult, { ok: false }>["error"], status: number) => answer({ ok: false, error }, status);

/**
 * Starts the caller's own trip with a recorded reason (`trips:own`; 2026-12-30); without a recording the Server Action
 * `startOwnTrip` is used, as a recording is larger than an action accepts. Multipart `input` (JSON, as the action's) and `voice`.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return refuse("forbidden", 403);
  if (Number(request.headers.get("content-length") ?? "0") > VOICE_MAX_BYTES + 64 * 1024) return refuse("voice", 413);
  const auth = await authorizeRequest("trips:own", { duringTask: true });
  if (!auth.ok) return auth.response;
  const form = await request.formData().catch(() => null);
  const voice = form?.get("voice");
  if (!(voice instanceof File) || voice.size === 0 || voice.size > VOICE_MAX_BYTES) return refuse("voice", 400);
  let input: unknown;
  try {
    input = JSON.parse(String(form?.get("input")));
  } catch {
    return refuse("invalid", 400);
  }
  const result = await startTripOf(auth.user, input, undefined, new Uint8Array(await voice.arrayBuffer()));
  return answer(result, result.ok ? 201 : result.error === "failed" ? 503 : result.error === "forbidden" ? 403 : 400);
}
