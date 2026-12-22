import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import { isUuid, parseClassifyInput } from "@/features/wallet/model";
import { classifyEntry, reportWalletError } from "@/features/wallet/server";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { formFields, statusOf } from "../form";

const noStore = { "Cache-Control": "private, no-store" };

/** Multipart: the purpose and invoice photo (`invoice`; required unless already attached) of one's own spending entry (`wallet:own`). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "notFound" }, { status: 404, headers: noStore });
  const auth = await authorizeRequest("wallet:own");
  if (!auth.ok) return auth.response;
  if (Number(request.headers.get("content-length") ?? "0") > PHOTO_MAX_BYTES + 64 * 1024) return NextResponse.json({ error: "tooLarge" }, { status: 413, headers: noStore });
  let form: FormData;
  try { form = await request.formData(); } catch { return NextResponse.json({ error: "invalidFile" }, { status: 400, headers: noStore }); }
  const invoice = form.get("invoice");
  const hasInvoice = invoice instanceof File && invoice.size > 0;
  if (hasInvoice && invoice.size > PHOTO_MAX_BYTES) return NextResponse.json({ error: "tooLarge" }, { status: 413, headers: noStore });
  const input = parseClassifyInput(formFields(form));
  if (!input.ok) return NextResponse.json({ error: input.error }, { status: 400, headers: noStore });
  try {
    const result = await classifyEntry(auth.user.id, auth.user.branchId, id, input.value, hasInvoice ? new Uint8Array(await invoice.arrayBuffer()) : null);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: statusOf(result.error), headers: noStore });
    return NextResponse.json({ number: result.number }, { status: 200, headers: noStore });
  } catch (error) {
    reportWalletError("classifyRoute", error);
    return NextResponse.json({ error: "failed" }, { status: 503, headers: noStore });
  }
}
