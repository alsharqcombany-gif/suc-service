import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import { isPhotoKind } from "@/features/work/model";
import { addTaskPhoto, reportWorkError } from "@/features/work/server";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };

/** Multipart: adds one photo (`photo`) to the "before" or "after" side, or as the "plate" photo (`phase`), of the Worker's own task in progress (`work:submit`). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
  const auth = await authorizeRequest("work:submit", { duringTask: true });
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "notFound" }, { status: 404, headers: noStore });

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > PHOTO_MAX_BYTES + 64 * 1024) return NextResponse.json({ error: "tooLarge" }, { status: 413, headers: noStore });
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "invalidFile" }, { status: 400, headers: noStore });
  }
  const phase = form.get("phase");
  if (!isPhotoKind(phase)) return NextResponse.json({ error: "invalidFile" }, { status: 400, headers: noStore });
  const photo = form.get("photo");
  if (!(photo instanceof File)) return NextResponse.json({ error: "invalidFile" }, { status: 400, headers: noStore });
  if (photo.size > PHOTO_MAX_BYTES) return NextResponse.json({ error: "tooLarge" }, { status: 413, headers: noStore });

  try {
    const result = await addTaskPhoto(auth.user.id, id, phase, new Uint8Array(await photo.arrayBuffer()));
    if (!result.ok) {
      const status = result.error === "notFound" ? 404 : result.error === "tooLarge" ? 413 : result.error === "notActive" || result.error === "tooManyPhotos" ? 409 : 400;
      return NextResponse.json({ error: result.error }, { status, headers: noStore });
    }
    return NextResponse.json({ count: result.count }, { status: 201, headers: noStore });
  } catch (error) {
    reportWorkError("photo", error);
    return NextResponse.json({ error: "failed" }, { status: 503, headers: noStore });
  }
}
