/**
 * Pauses of a task ("holds", user requests 2026-12-20): not a break, but room for a task of higher
 * priority. The Worker gives a reason and chooses 15 minutes or an open-ended time. The first 15
 * minutes on a task start at once; more than that, and every open-ended time, is decided by the Admin
 * or Follow-up. The first task is locked and resumes by itself: after the time, or when the other task
 * is done. A task the Admin assigns with a time pauses the Worker's own task for that long. Paused time
 * is not part of the duration. The rules are enforced by the database (migrations 20261220150000 and
 * 20261220190000); this is their pure, display side.
 */
export type HoldStatus = "requested" | "granted" | "rejected" | "cancelled";

export const HOLD_REASON_MIN = 2;
export const HOLD_REASON_MAX = 500;

/** The reason as stored: trimmed, 2–500 characters; null when invalid. */
export function parseHoldReason(value: unknown): string | null {
  const reason = typeof value === "string" ? value.trim() : "";
  return reason.length < HOLD_REASON_MIN || reason.length > HOLD_REASON_MAX ? null : reason;
}

/** A stored pause; `endsAt` is its planned end (null: until the higher-priority task is done), `endedAt` an earlier end. */
export type Hold = Readonly<{ reason: string; /** The recording added to the reason (signed, short-lived); null when none. */ voiceUrl: string | null; /** The recording's file was deleted after 90 days. */ voiceGone?: boolean; needsApproval: boolean; /** Who decided a further hold; null while it waits, and for the first one. */ decidedBy: string | null; status: HoldStatus; requestedAt: string; startedAt: string | null; endsAt: string | null; endedAt: string | null; openEnded: boolean; /** Caused by a task the Admin assigned with a time. */ byAdmin: boolean; /** The higher-priority task it made room for; null when none was started. */ priority: "open" | "done" | null }>;

export type HoldSummary = Readonly<{
  /** Holds that took place (the running one included) and their whole minutes so far. */
  count: number;
  minutes: number;
  /** Paused now. */
  paused: boolean;
  /** Planned end of the running pause; null when not paused, or until the higher-priority task is done. */
  until: string | null;
  /** A request awaits a decision. */
  requested: boolean;
  /** The latest request was rejected, and no hold was added since. */
  rejected: boolean;
  /** The higher-priority task is still open (also when the pause ran out before it was done). */
  priorityOpen: boolean;
  /** Even 15 minutes need approval now: the free ones were used, or this is more time. */
  needsApproval: boolean;
  /** Every hold and request, oldest first; `minutes` null when it never took place. */
  entries: readonly Readonly<{ reason: string; voiceUrl: string | null; voiceGone?: boolean; status: HoldStatus; at: string; /** When it ended or will end; null when it never took place, or until the higher-priority task is done. */ until: string | null; minutes: number | null; decidedBy: string | null; openEnded: boolean }>[];
}>;

export const NO_HOLDS: HoldSummary = { count: 0, minutes: 0, paused: false, until: null, requested: false, rejected: false, priorityOpen: false, needsApproval: false, entries: [] };

const endOf = (hold: Hold): number => (hold.endedAt ?? hold.endsAt ? Date.parse(hold.endedAt ?? hold.endsAt!) : Infinity);

/** Milliseconds on hold up to `now`. */
export function heldMs(holds: readonly Hold[], now: number): number {
  return holds.reduce((total, hold) => {
    if (hold.status !== "granted" || hold.startedAt === null) return total;
    return total + Math.max(0, Math.min(endOf(hold), now) - Date.parse(hold.startedAt));
  }, 0);
}

export function summarizeHolds(holds: readonly Hold[], now: number): HoldSummary {
  const granted = holds.filter((hold) => hold.status === "granted");
  const running = granted.find((hold) => endOf(hold) > now);
  const latest = [...holds].sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt))[0];
  const priorityOpen = holds.some((hold) => hold.priority === "open");
  return {
    count: granted.length,
    minutes: Math.round(heldMs(holds, now) / 60_000),
    paused: running !== undefined,
    until: running?.endsAt ?? null,
    requested: holds.some((hold) => hold.status === "requested"),
    rejected: latest?.status === "rejected",
    priorityOpen,
    needsApproval: priorityOpen || holds.some((hold) => !hold.needsApproval && !hold.byAdmin),
    entries: [...holds].sort((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt)).map((hold) => ({
      reason: hold.reason, voiceUrl: hold.voiceUrl, status: hold.status, at: hold.startedAt ?? hold.requestedAt, until: hold.status === "granted" ? hold.endedAt ?? hold.endsAt : null, minutes: hold.status === "granted" ? Math.round(heldMs([hold], now) / 60_000) : null, decidedBy: hold.decidedBy, openEnded: hold.openEnded, ...(hold.voiceGone ? { voiceGone: true } : {}),
    })),
  };
}

export type HoldError = "reason" | "voice" | "notFound" | "notActive" | "onHold" | "pending" | "decided" | "ownRequest" | "priorityOpen" | "forbidden" | "failed";

/** The database's refusal (`suc:<code>`) as a hold error; null when it is something else. */
export function holdErrorOf(message: string | undefined): HoldError | null {
  const codes: Readonly<Record<string, HoldError>> = { reason: "reason", not_found: "notFound", not_active: "notActive", on_hold: "onHold", pending: "pending", decided: "decided", own_request: "ownRequest", priority_open: "priorityOpen" };
  return codes[/suc:([a-z_]+)/.exec(message ?? "")?.[1] ?? ""] ?? null;
}

/** A request awaiting a decision, with what the task already used. */
export type HoldRequest = Readonly<{ id: string; worker: string; branch: string | null; task: string | null; vehicle: string | null; reason: string; voiceUrl: string | null; voiceGone?: boolean; openEnded: boolean; requestedAt: string; count: number; minutes: number; /** A hold on an assigned task (2026-12-22), not on a Worker's own task. */ assigned?: boolean }>;
