import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { parseStartInput, VOICE_MAX_BYTES } from "@/features/work/model";
import { reportWorkError, startTask, workBranchIds } from "@/features/work/server";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };

/**
 * Multipart "Start": a Worker starts a task (`work:submit`): type, vehicle
 * (or a new one: `vehicleId=new` with `newPlate` and `newBranchId`),
 * the "before" readings its type asks for (`reading-…`), participants (Workers of the task's branches; typed car-wash names were removed 2026-12-19), and an optional description, written or recorded
 * (`voice` file). "Before" photos are uploaded right after, one by one.
 * The start time is the server's. Allowed during an active task only to start the one task of higher
 * priority a paused task makes room for (`startTask`, and the database again).
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
  const auth = await authorizeRequest("work:submit", { duringTask: true });
  if (!auth.ok) return auth.response;

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > VOICE_MAX_BYTES + 64 * 1024) return NextResponse.json({ error: "voiceTooLarge" }, { status: 413, headers: noStore });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "failed" }, { status: 400, headers: noStore });
  }
  const voice = form.get("voice");
  const hasVoice = voice instanceof File && voice.size > 0;
  if (hasVoice && voice.size > VOICE_MAX_BYTES) return NextResponse.json({ error: "voiceTooLarge" }, { status: 413, headers: noStore });

  const input = parseStartInput({
    taskType: form.get("taskType"),
    vehicleId: form.get("vehicleId"),
    newPlate: form.get("newPlate"),
    newBranchId: form.get("newBranchId"),
    title: form.get("title"),
    participantIds: form.getAll("participantIds"),
    readings: Object.fromEntries([...form.entries()].filter(([name]) => name.startsWith("reading-")).map(([name, value]) => [name.slice(8), value])),
  });
  if (!input.ok) return NextResponse.json({ error: input.error }, { status: 400, headers: noStore });

  try {
    const branchIds = await workBranchIds(auth.user.role, auth.user.branchId);
    const result = await startTask(auth.user.id, auth.user.branchId, input.value, hasVoice ? { bytes: new Uint8Array(await voice.arrayBuffer()) } : null, branchIds, auth.user.role === "carwash");
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.error === "alreadyActive" ? 409 : result.error === "voiceTooLarge" ? 413 : 400, headers: noStore });
    return NextResponse.json({ id: result.id }, { status: 201, headers: noStore });
  } catch (error) {
    reportWorkError("start", error);
    return NextResponse.json({ error: "failed" }, { status: 503, headers: noStore });
  }
}
