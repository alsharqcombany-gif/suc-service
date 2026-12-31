"use client";

import { useMemo } from "react";
import { useRouter as useNextRouter } from "next/navigation";
import { openKept, opensKept } from "@/features/offline/client/navigate";

/**
 * The router of every component of the app (user request 2026-12-31). With a connection it is Next's own. Without one,
 * pages open as the device last kept them, and a page is not read again from a server that does not answer: Next would
 * load it anew instead, or wait for good.
 */
export function useRouter(): ReturnType<typeof useNextRouter> {
  const router = useNextRouter();
  return useMemo(() => ({
    ...router,
    push: (href, options) => (opensKept() ? void openKept(href) : router.push(href, options)),
    replace: (href, options) => (opensKept() ? void openKept(href, true) : router.replace(href, options)),
    refresh: () => { if (!opensKept()) router.refresh(); },
  }), [router]);
}
