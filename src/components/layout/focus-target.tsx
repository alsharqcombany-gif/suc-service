"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";

/**
 * Direct links to one record in a list (user request 2026-12-17: every notification, alert, and activity opens
 * the exact item it is about). A link such as `/?task=<id>` names the record; the list marks each row with
 * `data-focus="<param>:<id>"` and gives the named row the class `is-focused` (a highlight that plays once, in
 * CSS). Once the row is on screen it is scrolled into view, inside its card too.
 *
 * Returns the id named in the URL (null when none), so the list can reveal the row (e.g. past "Load more") and
 * mark it. `ready` changes when the list's rows change, so a row that arrives later is still scrolled to.
 */
export function useFocusTarget(param: string, ready: unknown): string | null {
  const id = useSearchParams().get(param);
  useEffect(() => {
    if (!id) return;
    const row = document.querySelector<HTMLElement>(`[data-focus="${param}:${CSS.escape(id)}"]`);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [id, param, ready]);
  return id;
}
