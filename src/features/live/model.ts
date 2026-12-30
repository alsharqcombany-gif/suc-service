import type { SystemRoleKey } from "../../lib/roles";

/**
 * Live updates (user request 2026-12-21). The database says WHAT changed over
 * private Realtime channels (migrations 20261221200000 and 20261221210000):
 * an area and record ids, never names, text or states. Open pages then read
 * just that part again through the server, which authorizes every read.
 */
export const LIVE_AREAS = [
  "messages", "notifications", "acks", "work", "holds", "tasks", "trips", "fleet", "delays", "support", "accounts", "people", "vault",
  // Branch inventory (2026-12-22): its movements and items, to the branch (its supervisor) only since 2026-12-23.
  "inventory",
  // Appeals against a poor evaluation (2026-12-22): to the Admins, Follow-up and the credited Workers.
  "appeals",
  // The Developer's notifications about the system itself (2026-12-28).
  "system",
] as const;
export type LiveArea = (typeof LIVE_AREAS)[number];

export const LIVE_EVENT = "changed";

export type LiveSignal = Readonly<{
  area: LiveArea;
  /** Unique per signal: a signal delivered twice is handled once. */
  id: string | null;
  /** Sent to a role or branch (many readers), not to this person alone. */
  wide: boolean;
  /** The records concerned (card, vehicle, workshop, person, ticket). null: not named, so any. */
  refs: readonly string[] | null;
  branch: string | null;
  /**
   * Chat only: a new message, a conversation read up to `at`, or a message edited or deleted (`changed`, no `by`).
   * `by`: who; `contact`: the other person, or the group (`group` true).
   */
  chat: Readonly<{ event: "new" | "read" | "changed"; by: string | null; contact: string; group: boolean; message: string | null; at: string | null }> | null;
}>;

/**
 * The channels a tab listens to; must match `public.live_topics`, which may allow more but refuses any other. In the
 * "view as" tab the signed-in account is an Admin or the Developer: it hears the Admin role (every
 * branch), never the viewed person's own channel.
 */
export function liveTopics(user: Readonly<{ id: string; role: SystemRoleKey | null; branchId: string | null; viewed: boolean }>): string[] {
  if (!user.role) return [];
  if (user.viewed) return ["live:role:admin"];
  const own = `live:user:${user.id.toLowerCase()}`;
  switch (user.role) {
    case "admin": return [own, "live:role:admin"];
    case "followup": return [own, "live:role:followup"];
    // Applications Department (2026-12-22): Drivers' trips and road incidents, every branch.
    case "applications": return [own, "live:role:applications"];
    // No Follow-up channel since 2026-12-26: its pages (vehicles, workshops) are closed to the Developer.
    case "developer": return [own, "live:role:developer", "live:role:admin", "live:role:applications"];
    case "supervisor": return user.branchId ? [own, `live:branch:${user.branchId.toLowerCase()}`] : [own];
    default: return [own];
  }
}

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** A received broadcast, or null when this version does not know it. */
export function parseLiveSignal(topic: string, payload: unknown): LiveSignal | null {
  if (!payload || typeof payload !== "object") return null;
  const data = payload as Record<string, unknown>;
  const area = LIVE_AREAS.find((known) => known === data.area);
  if (!area) return null;
  const refs = Array.isArray(data.refs) ? data.refs.filter((ref): ref is string => typeof ref === "string") : [];
  const by = text(data.by);
  const group = text(data.group);
  const contact = text(data.with) ?? group;
  const event = data.event === "new" || data.event === "read" || data.event === "changed" ? data.event : null;
  return {
    area,
    id: text(data.id),
    wide: !topic.startsWith("live:user:"),
    refs: refs.length > 0 ? refs : null,
    branch: text(data.branch),
    chat: area === "messages" && event && contact && (by || event === "changed")
      ? { event, by, contact, group: group !== null && text(data.with) === null, message: text(data.message), at: text(data.at) }
      : null,
  };
}

/** Whether a page about `records` (ids in its address) may show what the signal is about. A list (no records) always may. */
export function concerns(signal: LiveSignal, records: readonly string[]): boolean {
  if (records.length === 0 || (!signal.refs && !signal.branch)) return true;
  return records.some((record) => signal.branch === record || signal.refs?.includes(record) === true);
}

/** Remembers the last signals handled, so a replayed one is dropped. Signals without an id always pass. */
export class SeenSignals {
  private readonly ids = new Set<string>();
  constructor(private readonly limit = 200) {}
  isNew(signal: LiveSignal): boolean {
    if (!signal.id) return true;
    if (this.ids.has(signal.id)) return false;
    this.ids.add(signal.id);
    if (this.ids.size > this.limit) this.ids.delete(this.ids.values().next().value!);
    return true;
  }
}

// ── What each server-rendered page shows ────────────────────────────────────

const ADMIN_PAGES: Readonly<Record<string, readonly LiveArea[]>> = {
  dashboard: ["fleet", "delays", "trips", "work", "holds", "tasks"],
  branches: ["fleet", "delays", "trips", "work", "people"],
  // The map reads positions itself; the road incidents and overdue trips above it are part of the page.
  trips: ["trips", "delays"],
  saved: ["fleet"],
  // Every branch: the Workers' own board uses its branch channel instead (2026-12-23).
  // Its second tab is the Workers' re-evaluation requests ("appeals").
  excellence: ["work", "people", "appeals"],
  // The Vault and its supervisor accounts tab (bank account entries signal "vault", 2026-12-22).
  vault: ["vault"],
  // The feed itself is read by its own component; the Accounts tab is part of the page.
  notifications: ["accounts"],
};
const FOLLOWUP_PAGES: Readonly<Record<string, readonly LiveArea[]>> = {
  // "holds": the requests to pause a task are decided here (2026-12-24: they appeared only when something else refreshed the page).
  dashboard: ["fleet", "delays", "trips", "holds"],
  vehicles: ["fleet", "delays"],
  "worker-evaluation": ["work", "holds"],
  "maintenance-centers": ["fleet"],
  trips: ["trips", "delays"],
  saved: ["fleet"],
};
const APPLICATIONS_PAGES: Readonly<Record<string, readonly LiveArea[]>> = {
  dashboard: ["trips", "delays"],
  // "tasks": the tasks assigned to Drivers, on the driver profile (2026-12-24).
  drivers: ["trips", "tasks"],
  trips: ["trips", "delays"],
};
const SUPERVISOR_PAGES: Readonly<Record<string, readonly LiveArea[]>> = {
  // "holds": the Supervisor's own assigned tasks can be on hold (2026-12-22).
  dashboard: ["fleet", "delays", "tasks", "trips", "holds"],
  "maintenance-cards": ["fleet", "delays", "tasks"],
  workshops: ["fleet"],
  // Own bank account entries (2026-12-22) and the branch inventory.
  "bank-account": ["vault"],
  inventory: ["inventory"],
  trips: ["trips", "tasks"],
};
const FIELD_PAGES: Readonly<Record<string, readonly LiveArea[]>> = {
  dashboard: ["work", "holds", "tasks", "trips", "delays", "appeals"],
  // The Worker's trips are listed there too (2026-12-30).
  work: ["work", "holds", "tasks", "appeals", "trips"],
  trips: ["trips", "tasks"],
  vehicle: ["trips"],
};
const NONE: readonly LiveArea[] = [];

/**
 * The areas whose changes render the open page again. Not listed, on purpose: Messages and Support
 * (their components read their own changes), Reports (timed, expensive month figures),
 * the Worker's excellence board (its own branch channel), the profile and the Developer console (read on demand).
 */
export function livePageAreas(role: SystemRoleKey, page: string | null | undefined): readonly LiveArea[] {
  if (!page) return NONE;
  const pages = role === "admin" || role === "developer" ? ADMIN_PAGES : role === "followup" ? FOLLOWUP_PAGES : role === "applications" ? APPLICATIONS_PAGES : role === "supervisor" ? SUPERVISOR_PAGES : FIELD_PAGES;
  return pages[page] ?? NONE;
}
