import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { LOCALE_COOKIE, resolveLocale } from "@/features/auth/clean-routes";
import { authorizeRequest } from "@/features/auth/session";
import { cleanQuery, type SearchResults } from "@/features/search/model";
import { runSearch } from "@/features/search/server";

const NOTHING: SearchResults = { items: [], more: [], failed: [] };

/**
 * Global search (`?q=`) for the signed-in account, or the viewed one while viewing. What is searched follows
 * the account's role (`features/search`), never the request. A route, so a newer query can abort an older one.
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(undefined, { readOnly: true });
  if (!auth.ok) return auth.response;
  const query = cleanQuery(new URL(request.url).searchParams.get("q"));
  return NextResponse.json(query ? await runSearch(auth.user, query, resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value, null)) : NOTHING, { headers: { "Cache-Control": "private, no-store" } });
}
