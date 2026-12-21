import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { AVATAR_MAX_BYTES, type AvatarError } from "@/features/avatars/model";
import { reportAvatarError, setAvatar } from "@/features/avatars/server";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };
const STATUS: Readonly<Record<AvatarError, number>> = { invalidImage: 400, imageTooLarge: 413, forbidden: 403, failed: 503 };
const refuse = (error: AvatarError) => NextResponse.json({ error }, { status: STATUS[error], headers: noStore });

/** Changes the signed-in account's own picture: the account is always the session's, never a value from the request. */
async function change(request: Request, readImage: () => Promise<Uint8Array | AvatarError | null>) {
  if (!isSameOriginRequest(request)) return refuse("forbidden");
  // Any approved role; refused while viewing another account.
  const auth = await authorizeRequest();
  if (!auth.ok) return auth.response;
  const image = await readImage();
  if (typeof image === "string") return refuse(image);
  try {
    const result = await setAvatar(auth.user.id, image);
    return result.ok ? NextResponse.json({ ok: true }, { headers: noStore }) : refuse(result.error);
  } catch (error) {
    reportAvatarError("change", error);
    return refuse("failed");
  }
}

/** Multipart: sets the picture (`image`, a JPEG compressed on the device). */
export async function POST(request: Request) {
  return change(request, async () => {
    if (Number(request.headers.get("content-length") ?? "0") > AVATAR_MAX_BYTES + 64 * 1024) return "imageTooLarge";
    const image = await request.formData().then((form) => form.get("image")).catch(() => null);
    if (!(image instanceof File)) return "invalidImage";
    if (image.size > AVATAR_MAX_BYTES) return "imageTooLarge";
    return new Uint8Array(await image.arrayBuffer());
  });
}

/** Removes the picture; the initials show again. */
export async function DELETE(request: Request) {
  return change(request, async () => null);
}
