import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { parseReportPayload } from "@/features/tracking/model";
import { hasOpenTrip, ingestReport, reportTrackingError } from "@/features/tracking/server";
import { pendingTerms } from "@/features/terms/pending";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const MAX_BODY_BYTES = 64 * 1024;
const noStore = { "Cache-Control": "private, no-store" };

/**
 * Receives the signed-in Maintenance Supervisor's GPS points and device
 * status (JSON, also sent with `navigator.sendBeacon` when the page closes).
 * The user id comes from the session, never from the body; detection runs on
 * the server.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: noStore });
  const auth = await authorizeRequest("tracking:report", { duringTask: true, duringMaintenance: true, beforeTerms: true });
  if (!auth.ok) return auth.response;
  // Before the terms are agreed to, only a trip already under way goes on being recorded: its road would be lost.
  try {
    if ((await pendingTerms(auth.user.id)) !== null && !(await hasOpenTrip(auth.user.id))) return NextResponse.json({ error: "terms" }, { status: 403, headers: noStore });
  } catch {
    return NextResponse.json({ error: "Unavailable" }, { status: 503, headers: noStore });
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return NextResponse.json({ error: "Payload too large" }, { status: 413, headers: noStore });
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return NextResponse.json({ error: "Payload too large" }, { status: 413, headers: noStore });

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: noStore });
  }
  const now = Date.now();
  const payload = parseReportPayload(body, now);
  if (!payload) return NextResponse.json({ error: "Invalid report" }, { status: 400, headers: noStore });

  try {
    const result = await ingestReport(auth.user.id, payload, now);
    return NextResponse.json(result, { headers: noStore });
  } catch (error) {
    reportTrackingError("report", error);
    return NextResponse.json({ error: "Unavailable" }, { status: 503, headers: noStore });
  }
}
