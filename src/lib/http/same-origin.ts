/**
 * CSRF guard for Route Handlers that change state. Browsers send `Origin` on
 * cross-site POSTs (including `navigator.sendBeacon`); it must match the host
 * the request was sent to. Requests without `Origin` (same-origin GET-like
 * clients) fall back to `Sec-Fetch-Site` when present.
 */
export function isSameOriginRequest(request: Request): boolean {
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      return host !== null && new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  const site = request.headers.get("sec-fetch-site");
  return site === null || site === "same-origin" || site === "none";
}
