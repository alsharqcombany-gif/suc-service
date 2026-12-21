import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { VOICE_MAX_BYTES, type WorkError } from "@/features/work/model";
import { reportWorkError, setNotesVoice } from "@/features/work/server";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };
const STATUS: Partial<Record<WorkError, number>> = { forbidden: 403, notFound: 404, voiceTooLarge: 413, notActive: 409, onHold: 409, failed: 503 };
const refuse = (error: WorkError) => NextResponse.json({ error }, { status: STATUS[error] ?? 400, headers: noStore });

type Context = { params: Promise<{ id: string }> };

/** Multipart `voice`: records the notes of the Worker's own task in progress (`work:submit`), replacing an earlier recording or text. */
export async function POST(request: Request, { params }: Context) {
  if (!isSameOriginRequest(request)) return refuse("forbidden");
  const auth = await authorizeRequest("work:submit", { duringTask: true });
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!isUuid(id)) return refuse("notFound");
  if (Number(request.headers.get("content-length") ?? "0") > VOICE_MAX_BYTES + 64 * 1024) return refuse("voiceTooLarge");
  const voice = await request.formData().then((form) => form.get("voice"), () => null);
  if (!(voice instanceof File)) return refuse("invalidVoice");
  if (voice.size > VOICE_MAX_BYTES) return refuse("voiceTooLarge");
  return store(auth.user.id, id, new Uint8Array(await voice.arrayBuffer()));
}

/** Deletes the recorded notes while the task is in progress (`work:submit`). */
export async function DELETE(request: Request, { params }: Context) {
  if (!isSameOriginRequest(request)) return refuse("forbidden");
  const auth = await authorizeRequest("work:submit", { duringTask: true });
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!isUuid(id)) return refuse("notFound");
  return store(auth.user.id, id, null);
}

async function store(workerId: string, reportId: string, bytes: Uint8Array | null) {
  try {
    const result = await setNotesVoice(workerId, reportId, bytes ? { bytes } : null);
    return result.ok ? NextResponse.json({ url: result.url }, { headers: noStore }) : refuse(result.error);
  } catch (error) {
    reportWorkError("notesVoice", error);
    return refuse("failed");
  }
}
