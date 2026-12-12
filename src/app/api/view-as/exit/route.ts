import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { getAuditLogger, getAuditRequestContext } from "@/features/audit/server";
import { getCurrentUser, getSignedInUser } from "@/features/auth/session";
import { reportViewAsError } from "@/features/view-as/server";
import { VIEW_AS_COOKIE } from "@/features/view-as/model";
import { ROLE_BY_KEY } from "@/lib/roles";

/**
 * Ends "view as" and returns to the viewer's own dashboard (or, with
 * `?return=none`, answers 204 so the view tab can close). A GET so the
 * banner and a stale view (expired, account changed) can always leave;
 * ending a view grants nothing, so it needs no further check.
 */
export async function GET(request: Request) {
  const viewed = await getCurrentUser().catch(() => null);
  if (viewed?.viewedBy) {
    const actor = await getSignedInUser().catch(() => null);
    if (actor?.role) {
      await getAuditLogger().record({
        action: "security.view_as_ended",
        actor: { type: "user", userId: actor.id, role: ROLE_BY_KEY[actor.role] },
        outcome: "success",
        entity: { type: "user", id: viewed.id },
        request: getAuditRequestContext(await headers()),
      }).catch((error: unknown) => reportViewAsError("audit", error));
    }
  }
  // `?return=none`: the view tab closes itself, so nothing is rendered.
  const response = new URL(request.url).searchParams.get("return") === "none"
    ? new NextResponse(null, { status: 204 })
    : NextResponse.redirect(new URL("/", request.url), 303);
  response.cookies.delete(VIEW_AS_COOKIE);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
