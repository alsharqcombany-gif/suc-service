import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import { reportPhotoError, uploadMaintenancePhoto } from "@/features/photos/server";
import { isUuid } from "@/features/tracking/model";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };

/** Multipart upload of one maintenance photo (`cardId`, `photo`, optional `lat`/`lng`). */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
  const auth = await authorizeRequest("maintenance-photos:upload");
  if (!auth.ok) return auth.response;

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > PHOTO_MAX_BYTES + 64 * 1024) return NextResponse.json({ error: "tooLarge" }, { status: 413, headers: noStore });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "invalidFile" }, { status: 400, headers: noStore });
  }
  const cardId = form.get("cardId");
  const photo = form.get("photo");
  if (!isUuid(cardId)) return NextResponse.json({ error: "invalidCard" }, { status: 400, headers: noStore });
  if (!(photo instanceof File)) return NextResponse.json({ error: "invalidFile" }, { status: 400, headers: noStore });
  if (photo.size > PHOTO_MAX_BYTES) return NextResponse.json({ error: "tooLarge" }, { status: 413, headers: noStore });

  const lat = Number(form.get("lat"));
  const lng = Number(form.get("lng"));
  const location = form.get("lat") !== null && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;

  try {
    const result = await uploadMaintenancePhoto({
      userId: auth.user.id,
      unrestricted: auth.user.role === "developer",
      cardId,
      bytes: new Uint8Array(await photo.arrayBuffer()),
      location,
    });
    if (!result.ok) {
      const status = result.error === "tooLarge" ? 413 : result.error === "invalidCard" ? 403 : 400;
      return NextResponse.json({ error: result.error }, { status, headers: noStore });
    }
    return NextResponse.json({ photo: result.photo }, { status: 201, headers: noStore });
  } catch (error) {
    reportPhotoError("upload", error);
    return NextResponse.json({ error: "failed" }, { status: 503, headers: noStore });
  }
}
