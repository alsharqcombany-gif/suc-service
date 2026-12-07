import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import { parseWorkInput } from "@/features/work/model";
import { reportWorkError, submitReport } from "@/features/work/server";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };

/** Multipart: a Worker records one completed job with its photo (`work:submit`). */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
  const auth = await authorizeRequest("work:submit");
  if (!auth.ok) return auth.response;

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > PHOTO_MAX_BYTES + 64 * 1024) return NextResponse.json({ error: "tooLarge" }, { status: 413, headers: noStore });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "invalidFile" }, { status: 400, headers: noStore });
  }
  const photo = form.get("photo");
  if (!(photo instanceof File)) return NextResponse.json({ error: "invalidFile" }, { status: 400, headers: noStore });
  if (photo.size > PHOTO_MAX_BYTES) return NextResponse.json({ error: "tooLarge" }, { status: 413, headers: noStore });

  const input = parseWorkInput({
    title: form.get("title"),
    difficulty: form.get("difficulty"),
    durationMinutes: form.get("durationMinutes"),
    completedAt: form.get("completedAt"),
    notes: form.get("notes"),
    vehicleId: form.get("vehicleId"),
  }, Date.now());
  if (!input.ok) return NextResponse.json({ error: input.error }, { status: 400, headers: noStore });

  try {
    const result = await submitReport(auth.user.id, input.value, new Uint8Array(await photo.arrayBuffer()));
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.error === "tooLarge" ? 413 : 400, headers: noStore });
    return NextResponse.json({ id: result.id }, { status: 201, headers: noStore });
  } catch (error) {
    reportWorkError("submit", error);
    return NextResponse.json({ error: "failed" }, { status: 503, headers: noStore });
  }
}
