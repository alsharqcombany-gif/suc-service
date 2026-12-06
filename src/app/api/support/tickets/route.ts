import { NextResponse } from "next/server";
import { parseDescription, parseSubject } from "@/features/support/model";
import { errorResponse, noStore, readSupportForm } from "@/features/support/http";
import { createTicket, reportSupportError, supportErrorFrom } from "@/features/support/server";

/** Creates a support ticket owned by the caller: `subject`, `description`, up to 4 images in `attachments`. */
export async function POST(request: Request) {
  const input = await readSupportForm(request);
  if (!input.ok) return input.response;
  const subject = parseSubject(input.form.get("subject"));
  const description = parseDescription(input.form.get("description"));
  if (subject === null || description === null) return errorResponse("invalid");

  try {
    const result = await createTicket(input.actor, { subject, description, images: input.images });
    if (!result.ok) return errorResponse(result.error);
    return NextResponse.json({ detail: result.detail }, { status: 201, headers: noStore });
  } catch (error) {
    reportSupportError("create", error);
    return errorResponse(supportErrorFrom(error));
  }
}
