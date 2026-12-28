import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { isTourStepId } from "@/features/tour/model";
import { saveTourProgress } from "@/features/tour/server";
import { isTourRole } from "@/features/tour/steps";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };
const refuse = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

/**
 * How far the signed-in person is in their first-use tour: `{ step, done }`. The account is always the session's.
 * Refused while viewing another account.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return refuse("forbidden", 403);
  const auth = await authorizeRequest();
  if (!auth.ok) return auth.response;
  const { role } = auth.user;
  const body = (await request.json().catch(() => null)) as { step?: unknown; done?: unknown } | null;
  if (!isTourRole(role) || !isTourStepId(role, body?.step)) return refuse("invalid", 400);
  const saved = await saveTourProgress(auth.user, { step: body.step, done: body.done === true }).catch(() => false);
  return saved ? NextResponse.json({ ok: true }, { headers: noStore }) : refuse("failed", 503);
}
