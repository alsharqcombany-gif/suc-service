import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { resolveShortMapLink } from "@/features/communications/map-link";
import { isShortMapLink } from "@/features/communications/text";

/**
 * The place behind a Google Maps short link (`?url=https://maps.app.goo.gl/...`),
 * so a pasted link shows as a map. Only those links are followed.
 * Answered during an active task too: the destination of its trip may be a pasted link.
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest("communications:manage", { duringTask: true });
  if (!auth.ok) return auth.response;
  const url = new URL(request.url).searchParams.get("url") ?? "";
  if (url.length > 300 || !isShortMapLink(url)) return NextResponse.json({ error: "invalid" }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
  const place = await resolveShortMapLink(url);
  // A short link never changes its place; a miss may be a passing failure, so it is not kept.
  return NextResponse.json({ point: place?.point ?? null, name: place?.name ?? null }, { headers: { "Cache-Control": place ? "private, max-age=604800" : "private, no-store" } });
}
