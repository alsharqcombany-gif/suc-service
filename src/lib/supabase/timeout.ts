/**
 * Time limits for the server's Supabase requests (2026-12-23). Without one, a page, action or route waited as
 * long as a stalled database did. The limit covers the whole request, body included, and is above the
 * database's own 8 s statement timeout, so a slow statement normally ends there first with a clear error.
 */
export const REQUEST_TIMEOUT_MS = 10_000;
/** Uploads and downloads of files (at most 5 MB). */
export const FILE_TIMEOUT_MS = 30_000;

export function timeoutFor(url: string): number {
  const path = new URL(url).pathname;
  return path.startsWith("/storage/v1/object/") && !/^\/storage\/v1\/object\/(sign|list|info)\//.test(path) ? FILE_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
}

/**
 * `fetch` with a time limit, for `global.fetch` of the server clients. It rejects with an `AbortError`, not a
 * `TimeoutError`: postgrest-js repeats a read up to 3 times after any other failure, which would make 10 s about 47 s.
 */
export function fetchWithTimeout(limit: (url: string) => number = timeoutFor, request: typeof fetch = (input, init) => fetch(input, init)): typeof fetch {
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const ms = limit(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException(`Supabase did not answer within ${ms} ms`, "AbortError")), ms);
    // Still running while the body is read; it must not keep the process alive.
    (timer as { unref?: () => void }).unref?.();
    const own = init?.signal ?? (input instanceof Request ? input.signal : null);
    return request(input, { ...init, signal: own ? AbortSignal.any([own, controller.signal]) : controller.signal });
  };
}
