import { serviceReachable } from "@/lib/supabase/reachable";

/**
 * Answers without reading anything: lets a page check that the server can be reached, and its version, before it refreshes.
 * `?service`: also whether the services behind it answer (503 when not). Asked only by a page that already met a failure.
 */
export async function GET(request: Request) {
  const well = !new URL(request.url).searchParams.has("service") || (await serviceReachable());
  return new Response(null, { status: well ? 204 : 503, headers: { "Cache-Control": "no-store", "X-App-Version": process.env.APP_VERSION ?? "" } });
}
