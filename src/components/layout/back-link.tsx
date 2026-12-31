"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRouter } from "@/components/offline/router";
import { useEffect, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";

/**
 * "Back" on detail pages goes one step back, to the page the user came from (user request 2026-12-17),
 * not to a fixed list. The pages visited in this tab are tracked by `NavigationTracker` (in the app
 * shell); with no earlier page in the app (opened from a link, reloaded), the link goes to `href`.
 */

/** Paths visited in this tab, oldest first; a step back to the one before the last pops it. */
const visited: string[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const canGoBack = () => visited.length > 1;
const neverOnServer = () => false;

function visit(path: string) {
  if (visited.at(-1) === path) return;
  if (visited.at(-2) === path) visited.pop();
  else visited.push(path);
  for (const listener of listeners) listener();
}

/** Render once, in the app shell: records each page shown, so a back link knows whether a previous one exists. */
export function NavigationTracker() {
  const pathname = usePathname();
  useEffect(() => { visit(pathname); }, [pathname]);
  return null;
}

export function BackLink({ href, label, backLabel, className = "back-link", children }: Readonly<{
  /** Where to go when there is no earlier page in the app. */
  href: string;
  /** The label for `href` (e.g. "All cards"). */
  label: string;
  /** The label when going back to the previous page (e.g. "Back"); defaults to `label`. */
  backLabel?: string;
  className?: string;
  /** An icon before the label. */
  children?: ReactNode;
}>) {
  const router = useRouter();
  const history = useSyncExternalStore(subscribe, canGoBack, neverOnServer);
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    // A new tab or window (modifier keys, middle click) still opens `href`.
    if (!canGoBack() || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    router.back();
  };
  return <Link className={className} href={href} onClick={onClick}>{children}{history ? backLabel ?? label : label}</Link>;
}
