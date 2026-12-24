import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { parseHoldReason, type HoldError } from "@/features/work/holds";
import { addHoldWithVoice, reportHoldError } from "@/features/work/holds-server";
import { VOICE_MAX_BYTES } from "@/features/work/model";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };
const STATUS: Partial<Record<HoldError, number>> = { reason: 400, voice: 400, forbidden: 403, notFound: 404, failed: 503 };
const refuse = (error: HoldError) => NextResponse.json({ error }, { status: STATUS[error] ?? 409, headers: noStore });

/**
 * A hold whose reason comes with a voice recording (2026-12-24); without one the Server Actions `holdWorkTask` and
 * `holdMyTask` are used, as a recording is larger than an action accepts. `?kind=` "work" (the caller's own task,
 * `work:submit`) or "assigned" (a task assigned to them, `tasks:assigned`); multipart `id`, `reason`, `openEnded` ("1"/"0")
 * and `voice`. Answers `{ outcome }`.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return refuse("forbidden");
  if (Number(request.headers.get("content-length") ?? "0") > VOICE_MAX_BYTES + 64 * 1024) return refuse("voice");
  const kind = new URL(request.url).searchParams.get("kind");
  if (kind !== "work" && kind !== "assigned") return refuse("notFound");
  const auth = await authorizeRequest(kind === "work" ? "work:submit" : "tasks:assigned", { duringTask: true });
  if (!auth.ok) return auth.response;
  const form = await request.formData().catch(() => null);
  const id = form?.get("id");
  if (!form || !isUuid(id)) return refuse("notFound");
  const reason = parseHoldReason(form.get("reason"));
  const openEnded = form.get("openEnded");
  if (reason === null || (openEnded !== "1" && openEnded !== "0")) return refuse("reason");
  const voice = form.get("voice");
  if (!(voice instanceof File) || voice.size > VOICE_MAX_BYTES) return refuse("voice");
  try {
    const result = await addHoldWithVoice(auth.user.id, { kind, id: id.toLowerCase() }, reason, openEnded === "1", new Uint8Array(await voice.arrayBuffer()));
    if (!result.ok) return refuse(result.error);
    if (kind === "assigned") revalidatePath("/[locale]", "layout");
    return NextResponse.json({ outcome: result.outcome }, { status: 201, headers: noStore });
  } catch (error) {
    reportHoldError("addVoice", error);
    return refuse("failed");
  }
}
