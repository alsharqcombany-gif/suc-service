import "server-only";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { MAX_ATTACHMENTS, type SupportActor, type SupportError } from "./model";
import { readAttachments, supportActorOf, type ValidatedImage } from "./server";

/** Shared request handling for the multipart support Route Handlers (create, reply). */

export const noStore = { "Cache-Control": "private, no-store" };

const STATUS: Record<SupportError, number> = {
  forbidden: 403,
  notFound: 404,
  invalid: 400,
  invalidFile: 400,
  tooLarge: 413,
  tooManyFiles: 400,
  conflict: 409,
  notConfigured: 503,
  failed: 503,
};

export function errorResponse(error: SupportError) {
  return NextResponse.json({ error }, { status: STATUS[error], headers: noStore });
}

/** Same-origin check, `support:use`, size guard, and validated images. */
export async function readSupportForm(request: Request): Promise<
  { ok: true; actor: SupportActor; form: FormData; images: ValidatedImage[] } | { ok: false; response: NextResponse }
> {
  if (!isSameOriginRequest(request)) return { ok: false, response: errorResponse("forbidden") };
  const auth = await authorizeRequest("support:use");
  if (!auth.ok) return auth;

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_ATTACHMENTS * PHOTO_MAX_BYTES + 64 * 1024) return { ok: false, response: errorResponse("tooLarge") };

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { ok: false, response: errorResponse("invalid") };
  }
  const attachments = await readAttachments(form);
  if (!attachments.ok) return { ok: false, response: errorResponse(attachments.error) };
  return { ok: true, actor: supportActorOf(auth.user), form, images: attachments.images };
}
