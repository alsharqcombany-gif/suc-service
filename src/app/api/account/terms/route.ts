import { NextResponse } from "next/server";
import { getSignedInUser } from "@/features/auth/session";
import { TERMS_VERSION } from "@/features/terms/content";
import { pendingTerms } from "@/features/terms/pending";
import { acceptTerms, reportTermsError } from "@/features/terms/server";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };
const answer = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: noStore });

/** The account is always the session's own, also in a tab that views another account: nobody agrees for anybody else. */
const signedIn = () => getSignedInUser().catch(() => undefined);

/** Whether the signed-in account must still agree to the terms: `{ pending }`. */
export async function GET() {
  const user = await signedIn();
  if (user === undefined) return answer({ error: "unavailable" }, 503);
  if (!user?.role) return answer({ error: "forbidden" }, user ? 403 : 401);
  try {
    return answer({ pending: (await pendingTerms(user.id, true)) !== null });
  } catch {
    return answer({ error: "unavailable" }, 503);
  }
}

/** The signed-in person agrees to `{ version }`, the one shown to them. Answers ok only once it is stored; asking again changes nothing. */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return answer({ error: "forbidden" }, 403);
  const user = await signedIn();
  if (user === undefined) return answer({ error: "unavailable" }, 503);
  if (!user?.role) return answer({ error: "forbidden" }, user ? 403 : 401);
  const body = (await request.json().catch(() => null)) as { version?: unknown } | null;
  // A page opened before a newer text was deployed: they have not been shown this one.
  if (body?.version !== TERMS_VERSION) return answer({ error: "changed" }, 409);
  try {
    return (await acceptTerms(user.id, TERMS_VERSION)) ? answer({ ok: true }) : answer({ error: "changed" }, 409);
  } catch (error) {
    reportTermsError("accept", error);
    return answer({ error: "unavailable" }, 503);
  }
}
