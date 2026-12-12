/**
 * Escalation of late maintenance cards (pure, no I/O). User decision 2026-12-10:
 *
 * 1. The Maintenance Supervisor is late on an open card when it has had no
 *    activity for SUPERVISOR_IDLE_HOURS, or when its due date passed and it has
 *    had no activity since.
 * 2. Follow-up then has FOLLOWUP_HOURS to request an update ("Request update").
 * 3. After a request, the supervisor has RESPONSE_HOURS to respond (any card
 *    activity other than a request).
 * A missed deadline in step 2 or 3 escalates the card to the Admin dashboard.
 * Any card activity starts the cycle again.
 */

export const SUPERVISOR_IDLE_HOURS = 48;
export const FOLLOWUP_HOURS = 24;
export const RESPONSE_HOURS = 24;
/**
 * The supervisor is reminded this many hours before becoming late (user
 * decision 2026-12-12: at 24 hours without activity, before Follow-up is told).
 */
export const SUPERVISOR_REMINDER_HOURS = 24;
const HOUR_MS = 3_600_000;

export type EscalationInput = Readonly<{
  stage: string;
  dueAt: string | null;
  /** Latest activity on the card by anyone, requests excluded (card update or event). */
  lastActivityAt: string;
  /** Times of the card's "Request update" events. */
  requests: readonly string[];
}>;

export type EscalationReason = "no_followup_request" | "no_supervisor_response";

export type EscalationState =
  /** Closed, or the supervisor is not late. */
  | Readonly<{ status: "on_track" }>
  /** The supervisor is late; Follow-up has until `deadline` to request an update. */
  | Readonly<{ status: "awaiting_followup"; lateSince: string; deadline: string }>
  /** Follow-up requested an update; the supervisor has until `deadline` to respond. */
  | Readonly<{ status: "awaiting_supervisor"; lateSince: string | null; requestedAt: string; deadline: string }>
  /** Escalated to the Admin since `since`. */
  | Readonly<{ status: "escalated"; reason: EscalationReason; lateSince: string | null; requestedAt: string | null; since: string }>;

const iso = (ms: number) => new Date(ms).toISOString();

/** When the supervisor became (or becomes) late, as epoch ms. */
function lateAt(dueAt: string | null, lastActivity: number): number {
  const idle = lastActivity + SUPERVISOR_IDLE_HOURS * HOUR_MS;
  const due = dueAt === null ? NaN : Date.parse(dueAt);
  return Number.isFinite(due) && lastActivity < due ? Math.min(due, idle) : idle;
}

/** When the supervisor of an open card is reminded, and when they become late (epoch ms). */
export function supervisorDeadlines(input: EscalationInput): Readonly<{ remindAt: number; lateAt: number }> {
  const lastActivity = Date.parse(input.lastActivityAt);
  const late = lateAt(input.dueAt, lastActivity);
  return { remindAt: Math.max(lastActivity, late - SUPERVISOR_REMINDER_HOURS * HOUR_MS), lateAt: late };
}

export function cardEscalation(input: EscalationInput, now: number): EscalationState {
  if (input.stage === "closed") return { status: "on_track" };
  const lastActivity = Date.parse(input.lastActivityAt);
  // Only a request made after the latest activity is still waiting for an answer; the earliest starts the clock.
  const request = input.requests
    .map((value) => Date.parse(value))
    .filter((value) => Number.isFinite(value) && value >= lastActivity)
    .sort((a, b) => a - b)[0];
  const late = lateAt(input.dueAt, lastActivity);
  const lateSince = late <= now ? iso(late) : null;
  const followupDeadline = late + FOLLOWUP_HOURS * HOUR_MS;

  if (request !== undefined && request <= followupDeadline) {
    const deadline = request + RESPONSE_HOURS * HOUR_MS;
    if (now >= deadline) return { status: "escalated", reason: "no_supervisor_response", lateSince, requestedAt: iso(request), since: iso(deadline) };
    return { status: "awaiting_supervisor", lateSince, requestedAt: iso(request), deadline: iso(deadline) };
  }
  if (now >= followupDeadline) {
    // Follow-up missed its deadline; a late request does not undo the escalation, only supervisor activity does.
    return { status: "escalated", reason: "no_followup_request", lateSince, requestedAt: request === undefined ? null : iso(request), since: iso(followupDeadline) };
  }
  if (now >= late) return { status: "awaiting_followup", lateSince: iso(late), deadline: iso(followupDeadline) };
  return { status: "on_track" };
}

/** Whether Follow-up may request an update now: an open card without an unanswered request. */
export function canRequestUpdate(state: EscalationState, stage: string): boolean {
  if (stage === "closed") return false;
  if (state.status === "awaiting_supervisor") return false;
  return !(state.status === "escalated" && state.requestedAt !== null);
}

export const UPDATE_REQUEST_EVENT = "update_requested";

/** Builds the input from a card and its events: requests, and the latest other activity (card update or event). */
export function escalationInputOf(
  card: Readonly<{ stage: string; dueAt: string | null; updatedAt: string }>,
  events: readonly Readonly<{ kind: string; createdAt: string }>[],
): EscalationInput {
  let last = Date.parse(card.updatedAt);
  const requests: string[] = [];
  for (const event of events) {
    if (event.kind === UPDATE_REQUEST_EVENT) requests.push(event.createdAt);
    else last = Math.max(last, Date.parse(event.createdAt));
  }
  return { stage: card.stage, dueAt: card.dueAt, lastActivityAt: iso(last), requests };
}
