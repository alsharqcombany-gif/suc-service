import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { parseFaultDescription, type FaultError } from "@/features/faults/model";
import { createFaultReport, reportFaultError } from "@/features/faults/server";
import { VOICE_MAX_BYTES } from "@/features/work/model";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };
const STATUS: Partial<Record<FaultError, number>> = {
  forbidden: 403, notFound: 404, voiceTooLarge: 413, notActive: 409, onHold: 409, alreadyReported: 409, noVehicle: 409, failed: 503,
};
const refuse = (error: FaultError) => NextResponse.json({ error }, { status: STATUS[error] ?? 400, headers: noStore });

/**
 * «اكتشاف عطل» (2026-12-22). Multipart `category` and the reason, as `description` or as a recording (`voice`, which replaces the text): reports a fault on
 * the Worker's own task in progress (`work:submit`). The task's type decides whether the task ends as
 * transferred to maintenance; the vehicle's supervisor is warned. Photos follow one by one
 * (`POST /api/vehicle-faults/[id]/photos`). Answers `{ faultId, transferred }`.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginRequest(request)) return refuse("forbidden");
  const auth = await authorizeRequest("work:submit", { duringTask: true });
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!isUuid(id)) return refuse("notFound");
  if (Number(request.headers.get("content-length") ?? "0") > VOICE_MAX_BYTES + 64 * 1024) return refuse("voiceTooLarge");
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return refuse("invalidDescription");
  }
  const category = form.get("category");
  if (!isUuid(category)) return refuse("invalidCategory");
  const voice = form.get("voice");
  if (voice !== null && !(voice instanceof File)) return refuse("invalidVoice");
  if (voice && voice.size > VOICE_MAX_BYTES) return refuse("voiceTooLarge");
  const description = parseFaultDescription(form.get("description"), voice !== null);
  if (!description.ok) return refuse(description.error);

  try {
    const result = await createFaultReport(auth.user.id, id, {
      categoryId: category,
      description: description.value,
      voice: voice ? new Uint8Array(await voice.arrayBuffer()) : null,
    });
    return result.ok ? NextResponse.json(result.value, { status: 201, headers: noStore }) : refuse(result.error);
  } catch (error) {
    reportFaultError("create", error);
    return refuse("failed");
  }
}
