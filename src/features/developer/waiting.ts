/**
 * What waits for the Developer's answer, on the overview (user request 2026-12-28: something more important in the place
 * of the configuration, which moved to its own Settings page). Pure: what counts, its order and where it opens.
 * Reading is in waiting-server.ts.
 */
import type { SystemRoleKey } from "../../lib/roles";
import type { SystemEvent, SystemEventKind } from "./events";

export const WAITING_KINDS = ["recovery", "ticket", "registration", "problem"] as const;
export type WaitingKind = (typeof WAITING_KINDS)[number];
export type WaitingProblem = Exclude<SystemEventKind, "check">;

export type WaitingItem = Readonly<{
  kind: WaitingKind;
  id: string;
  /** Waiting since. */
  at: string;
  /** Who asks. */
  name: string | null;
  role: SystemRoleKey | null;
  /** A ticket's subject and number. */
  subject: string | null;
  number: number | null;
  /** What happened, for a problem. */
  problem: WaitingProblem | null;
  critical: boolean;
}>;

export type DeveloperWaiting = Readonly<{ items: readonly WaitingItem[]; /** Something could not be read, so the list may be missing items. */ incomplete: boolean }>;

const BLANK = { name: null, role: null, subject: null, number: null, problem: null, critical: false } as const;
export function waitingItem(item: Pick<WaitingItem, "kind" | "id" | "at"> & Partial<WaitingItem>): WaitingItem {
  return { ...BLANK, ...item };
}

/** Open problems of the system. Health checks are left out: the health card on the same page already shows them. */
export function waitingProblems(open: readonly SystemEvent[]): WaitingItem[] {
  return open.flatMap((event) => event.kind === "check" || event.level === "info" || event.resolvedAt !== null ? []
    : [waitingItem({ kind: "problem", id: String(event.id), at: event.openedAt, problem: event.kind, critical: event.level === "critical" })]);
}

/** A severe problem first, then people who cannot sign in (their request ends after a day), tickets, new accounts, small problems; the longest wait first in each. */
export function sortWaiting(items: readonly WaitingItem[]): WaitingItem[] {
  const rank = (item: WaitingItem) => (item.critical ? -1 : WAITING_KINDS.indexOf(item.kind));
  return [...items].sort((a, b) => rank(a) - rank(b) || Date.parse(a.at) - Date.parse(b.at));
}

/** The exact record, highlighted where it is listed. */
export function waitingHref({ kind, id }: Pick<WaitingItem, "kind" | "id">): string {
  const record = encodeURIComponent(id);
  switch (kind) {
    case "recovery": return `/users?recovery=${record}`;
    case "registration": return `/users?request=${record}`;
    case "ticket": return `/support?ticket=${record}`;
    case "problem": return `/notifications?event=${record}`;
  }
}
