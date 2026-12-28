"use client";

import { ServerLink } from "@/components/offline/server-link";
import { useNavBadges } from "@/components/layout/nav-badges";
import { badgeText } from "@/features/navigation/model";
import type { Messages } from "@/i18n/types";
import type { SystemRoleKey } from "@/lib/roles";

/**
 * The Admin's page has two sections, each its own URL (user request 2026-12-23): the board, and the
 * Workers' re-evaluation requests with the same count as the sidebar.
 */
export function ExcellenceTabs({ messages, userId, role, active }: Readonly<{ messages: Messages; userId: string; role: SystemRoleKey; active: "board" | "requests" }>) {
  const copy = messages.appeals.tabs;
  const open = useNavBadges(true, userId, role)?.evaluationRequests;
  const count = badgeText(open);
  return (
    <nav className="reports-tabs span-all" aria-label={copy.label}>
      <ServerLink href="/excellence" className={active === "board" ? "is-active" : undefined} aria-current={active === "board" ? "page" : undefined}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z" /></svg>
        {copy.board}
      </ServerLink>
      <ServerLink href="/excellence?tab=requests" className={active === "requests" ? "is-active" : undefined} aria-current={active === "requests" ? "page" : undefined}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14-4.5L4 8.5M4 4v4.5h4.5" /><path d="M4 13a8 8 0 0 0 14 4.5l2-2M20 20v-4.5h-4.5" /><path d="m9 12 2 2 4-4" /></svg>
        {copy.requests}
        {count ? <span className="nav-badge alert" aria-label={messages.navigation.badges.evaluationRequests.replace("{count}", String(open))}>{count}</span> : null}
      </ServerLink>
    </nav>
  );
}
