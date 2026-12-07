/**
 * Maintenance Supervisor dashboard (pure, no I/O). Layout follows the
 * Maintenance Officer prototype (`prime-branch-design/Maintenance Officer`,
 * #dashboard); every figure is derived from the supervisor's own cards and
 * workshops. Nothing here is persisted.
 */

import type { WorkshopSummary } from "@/features/workshops/model";
import { isPastDue, nextFollowUpAt, type CardSummary, type Priority, type Stage } from "./model";

/** A newly detected card that has not left for the workshop after this long is flagged "not started". */
export const NOT_STARTED_HOURS = 24;
const HOUR_MS = 3_600_000;

const PENDING_STAGES: readonly Stage[] = ["detected", "to_workshop"];
const TESTING_STAGES: readonly Stage[] = ["inspection", "cleaning"];

export type SupervisorMetrics = Readonly<{
  total: number;
  open: number;
  inProgress: number;
  pending: number;
  onHold: number;
  testing: number;
  returning: number;
  closed: number;
  pastDue: number;
  /** Average cost of closed cards: the actual cost when recorded, else the estimate; null without any. */
  averageClosedCost: number | null;
  costedClosed: number;
}>;

export function supervisorMetrics(cards: readonly CardSummary[], now: number): SupervisorMetrics {
  const count = (stages: readonly Stage[]) => cards.filter((card) => stages.includes(card.stage)).length;
  const closed = cards.filter((card) => card.stage === "closed");
  const costs = closed.map((card) => card.actualCost ?? card.estimatedCost).filter((value): value is number => value !== null);
  return {
    total: cards.length,
    open: cards.length - closed.length,
    inProgress: count(["in_progress"]),
    pending: count(PENDING_STAGES),
    onHold: count(["on_hold"]),
    testing: count(TESTING_STAGES),
    returning: count(["returning"]),
    closed: closed.length,
    pastDue: cards.filter((card) => isPastDue(card, now)).length,
    averageClosedCost: costs.length ? Math.round(costs.reduce((sum, value) => sum + value, 0) / costs.length) : null,
    costedClosed: costs.length,
  };
}

const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2 };

/** Open cards for the dashboard table: past due first, then by priority, then most recently updated. */
export function dashboardCards(cards: readonly CardSummary[], now: number): CardSummary[] {
  return cards
    .filter((card) => card.stage !== "closed")
    .sort((a, b) =>
      Number(isPastDue(b, now)) - Number(isPastDue(a, now))
      || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
      || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

/** Whole days a card is past its expected completion date (0 when not past due). */
export function daysPastDue(card: Pick<CardSummary, "dueAt" | "stage">, now: number): number {
  if (!isPastDue(card, now) || card.dueAt === null) return 0;
  return Math.max(1, Math.floor((now - Date.parse(card.dueAt)) / (24 * HOUR_MS)));
}

/** Most severe first. */
export const ALERT_KINDS = ["past_due", "on_hold", "follow_up", "not_started"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export type CardAlert = Readonly<{ kind: AlertKind; card: CardSummary; /** When the condition began. */ since: string }>;

/** The most severe condition of an open card that needs the supervisor's attention, or null. */
export function cardAlert(card: CardSummary, now: number): CardAlert | null {
  if (card.stage === "closed") return null;
  if (isPastDue(card, now) && card.dueAt) return { kind: "past_due", card, since: card.dueAt };
  if (card.stage === "on_hold") return { kind: "on_hold", card, since: card.stageChangedAt };
  const followUp = nextFollowUpAt(card);
  if (followUp !== null && Date.parse(followUp) < now) return { kind: "follow_up", card, since: followUp };
  if (card.stage === "detected" && now - Date.parse(card.openedAt) > NOT_STARTED_HOURS * HOUR_MS) {
    return { kind: "not_started", card, since: new Date(Date.parse(card.openedAt) + NOT_STARTED_HOURS * HOUR_MS).toISOString() };
  }
  return null;
}

/** One alert per open card, most severe kind first, then the longest-standing first. */
export function cardAlerts(cards: readonly CardSummary[], now: number): CardAlert[] {
  return cards
    .map((card) => cardAlert(card, now))
    .filter((alert): alert is CardAlert => alert !== null)
    .sort((a, b) => ALERT_KINDS.indexOf(a.kind) - ALERT_KINDS.indexOf(b.kind) || Date.parse(a.since) - Date.parse(b.since));
}

/** Workshops holding the supervisor's open cards: late ones first, then by open cards. */
export function busyWorkshops(workshops: readonly WorkshopSummary[]): WorkshopSummary[] {
  return workshops
    .filter((workshop) => workshop.openCards > 0)
    .sort((a, b) => b.pastDueCards - a.pastDueCards || b.openCards - a.openCards || a.name.localeCompare(b.name));
}

/** Sidebar counters: open cards, and workshops with a past-due card of the supervisor. */
export function navCardCounts(cards: readonly CardSummary[], now: number): { openCards: number; lateWorkshops: number } {
  const late = new Set<string>();
  for (const card of cards) if (card.centerId && isPastDue(card, now)) late.add(card.centerId);
  return { openCards: cards.filter((card) => card.stage !== "closed").length, lateWorkshops: late.size };
}
