/** Answers without reading anything: lets a page check that the server can be reached, and its version, before it refreshes. */
export function GET() {
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store", "X-App-Version": process.env.APP_VERSION ?? "" } });
}
