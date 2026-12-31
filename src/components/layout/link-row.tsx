"use client";

import { useRouter } from "@/components/offline/router";
import type { ReactNode } from "react";

/** A table row that opens `href` wherever it is pressed, for server-rendered tables. Its first cell holds the real link, for the keyboard and new tabs. */
export function LinkRow({ href, children }: Readonly<{ href: string; children: ReactNode }>) {
  const router = useRouter();
  return (
    <tr className="is-clickable" onClick={(event) => {
      if (event.target instanceof Element && event.target.closest("a, button")) return;
      router.push(href);
    }}>{children}</tr>
  );
}
