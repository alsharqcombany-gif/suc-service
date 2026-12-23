/**
 * How long the browser waits for one of the app's own reads. Above the server's 10 s limit per Supabase request
 * (`lib/supabase/timeout.ts`), so the server's answer normally comes first; this covers a connection that hangs.
 * Only for requests that are safe to repeat: giving up on a send or an upload that was saved would invite a duplicate.
 */
export const READ_TIMEOUT_MS = 15_000;

/** For a read's `signal`: the request fails, like a lost connection, once the limit passes. */
export const readTimeout = (): AbortSignal => AbortSignal.timeout(READ_TIMEOUT_MS);
