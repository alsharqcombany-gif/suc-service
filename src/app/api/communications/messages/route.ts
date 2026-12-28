import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { ATTACHMENT_MAX_BYTES, isContactId, parseCaption, type CommunicationError } from "@/features/communications/model";
import { errorFromStore, reportCommunicationError, sendAttachmentMessage } from "@/features/communications/server";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };

function fail(error: CommunicationError) {
  const status = error === "forbidden" || error === "messagesClosed" ? 403 : error === "tooLarge" ? 413 : error === "invalid" ? 400 : 503;
  return NextResponse.json({ error }, { status, headers: noStore });
}

/**
 * Multipart: sends one image or voice recording (`attachment`, up to 5 MB) with
 * optional text (`body`) to `contactId` or to the group `groupId`, answering `replyTo` if given. Text-only messages keep using the
 * `../text` route. The contact's reach is checked by
 * the database (same rules as text); the file type is read from its bytes.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return fail("forbidden");
  const auth = await authorizeRequest("communications:manage");
  if (!auth.ok) return auth.response;

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > ATTACHMENT_MAX_BYTES + 64 * 1024) return fail("tooLarge");

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail("invalid");
  }
  // A contact, or a group (`groupId`) the sender is a member of (checked by the database).
  const groupId = form.get("groupId");
  const contactId = groupId ?? form.get("contactId");
  if (!isContactId(contactId) || contactId === auth.user.id) return fail("forbidden");
  const caption = parseCaption(form.get("body"));
  if (caption === null) return fail("invalid");
  const replyTo = form.get("replyTo");
  if (replyTo !== null && !isContactId(replyTo)) return fail("invalid");
  const file = form.get("attachment");
  if (!(file instanceof File) || file.size === 0) return fail("invalid");
  if (file.size > ATTACHMENT_MAX_BYTES) return fail("tooLarge");

  try {
    const result = await sendAttachmentMessage(auth.user.id, { kind: groupId !== null ? "group" : "direct", id: contactId }, caption, new Uint8Array(await file.arrayBuffer()), replyTo);
    if (!result.ok) return fail(result.error);
    return NextResponse.json({ message: result.message }, { status: 201, headers: noStore });
  } catch (error) {
    reportCommunicationError("sendAttachment", error);
    return fail(errorFromStore(error));
  }
}
