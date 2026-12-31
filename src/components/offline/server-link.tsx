"use client";

import Link from "next/link";
import { useRouter } from "@/components/offline/router";
import type { ComponentProps } from "react";
import { pageHere } from "@/features/offline/client/worker";
import { useOffline } from "./offline-provider";

/**
 * For another view of a page that the server makes (a filter, a month, a form). Without a connection the device would
 * show the page as it was, as if nothing was asked: it opens only when that very view is kept here, else the page says
 * that this needs a connection.
 */
export function useServerView(): (href: string, go: () => void) => void {
  const offline = useOffline();
  return (href, go) => {
    if (!offline || offline.state.online) return go();
    void pageHere(offline.userId, href).catch(() => false).then((here) => (here ? go() : offline.needsConnection()));
  };
}

/** A link to such a view. `sends`: a form whose changes only the server can take; never opened from its copy. */
export function ServerLink({ href, scroll, sends = false, ...rest }: Omit<ComponentProps<typeof Link>, "href" | "onClick"> & Readonly<{ href: string; sends?: boolean }>) {
  const router = useRouter();
  const offline = useOffline();
  const open = useServerView();
  return (
    <Link {...rest} data-server-view="" href={href} scroll={scroll} onClick={(event) => {
      if (!offline || offline.state.online || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      if (sends) offline.needsConnection();
      else open(href, () => router.push(href, { scroll }));
    }} />
  );
}
