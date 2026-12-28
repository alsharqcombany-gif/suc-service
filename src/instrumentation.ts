import type { Instrumentation } from "next";

/** Every page or request that failed on the server is told to the Developer (features/developer/events-server.ts). */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  // Written this way round so the other runtime's bundle leaves the server code out.
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.VERCEL_ENV === "production") {
    const [{ isVisitorGone }, { recordPageError }] = await Promise.all([import("@/features/developer/events"), import("@/features/developer/events-server")]);
    if (isVisitorGone(error)) return;
    const text = (value: unknown) => (typeof value === "string" ? value.slice(0, 100) : null);
    const { name, digest, code } = (error ?? {}) as { name?: unknown; digest?: unknown; code?: unknown };
    // The error's own words can hold a person's data, so only its name and codes are kept; Vercel's log has the rest under `digest`.
    await recordPageError(context.routePath, { type: context.routeType, method: text(request.method), name: text(name), code: text(code), digest: text(digest) });
  }
};
