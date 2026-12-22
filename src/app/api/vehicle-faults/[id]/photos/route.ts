import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import type { FaultError } from "@/features/faults/model";
import { addFaultPhoto, reportFaultError } from "@/features/faults/server";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };
const STATUS: Partial<Record<FaultError, number>> = { forbidden: 403, notFound: 404, tooLarge: 413, notActive: 409, tooManyPhotos: 409, failed: 503 };
const refuse = (error: FaultError) => NextResponse.json({ error }, { status: STATUS[error] ?? 400, headers: noStore });

/** Multipart `photo`: adds one photo to the Worker's own fault report, within an hour of reporting (`work:submit`). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginRequest(request)) return refuse("forbidden");
  const auth = await authorizeRequest("work:submit", { duringTask: true });
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!isUuid(id)) return refuse("notFound");
  if (Number(request.headers.get("content-length") ?? "0") > PHOTO_MAX_BYTES + 64 * 1024) return refuse("tooLarge");
  const photo = await request.formData().then((form) => form.get("photo"), () => null);
  if (!(photo instanceof File)) return refuse("invalidFile");
  if (photo.size > PHOTO_MAX_BYTES) return refuse("tooLarge");
  try {
    const result = await addFaultPhoto(auth.user.id, id, new Uint8Array(await photo.arrayBuffer()));
    return result.ok ? NextResponse.json(result.value, { status: 201, headers: noStore }) : refuse(result.error);
  } catch (error) {
    reportFaultError("photo", error);
    return refuse("failed");
  }
}
