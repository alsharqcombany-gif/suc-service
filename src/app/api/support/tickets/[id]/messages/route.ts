import { NextResponse } from "next/server";
import { isTicketId, parseReply } from "@/features/support/model";
import { errorResponse, noStore, readSupportForm } from "@/features/support/http";
import { replyToTicket, reportSupportError, supportErrorFrom } from "@/features/support/server";

/** Adds a reply to a ticket the caller may see: `body`, up to 4 images in `attachments`. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isTicketId(id)) return errorResponse("notFound");
  const input = await readSupportForm(request);
  if (!input.ok) return input.response;
  const body = parseReply(input.form.get("body"));
  if (body === null) return errorResponse("invalid");

  try {
    const result = await replyToTicket(input.actor, id, { body, images: input.images });
    if (!result.ok) return errorResponse(result.error);
    return NextResponse.json({ detail: result.detail }, { status: 201, headers: noStore });
  } catch (error) {
    reportSupportError("reply", error);
    return errorResponse(supportErrorFrom(error));
  }
}
