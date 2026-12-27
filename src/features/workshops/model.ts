/**
 * Workshops (maintenance centers): form parsing and derived values (pure).
 * Fields follow the Maintenance Officer prototype (user request, 2026-12-06).
 */
import { AS_TYPED, inBothLanguages, type ContentText } from "../translation/model";
import { formatPhone, matchesPhone } from "../../lib/phone";

export const WORKSHOP_KINDS = ["internal", "external"] as const;
export type WorkshopKind = (typeof WORKSHOP_KINDS)[number];

export const RATING_CRITERIA = ["quality", "speed", "cost", "service"] as const;
export type RatingCriterion = (typeof RATING_CRITERIA)[number];
export type Rating = Readonly<Record<RatingCriterion, number>>;

export const WORKSHOP_ERRORS = ["invalid", "name", "phone", "technicians", "branch", "duplicate", "rating", "not_found", "forbidden", "stale", "failed"] as const;
export type WorkshopError = (typeof WORKSHOP_ERRORS)[number];

/** Displayed state: deactivated, has open cards past their expected completion, or active. */
export type WorkshopState = "active" | "late" | "inactive";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (value: unknown): string => (typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "");

export type WorkshopInput = Readonly<{
  name: string;
  kind: WorkshopKind;
  branchId: string | null;
  address: string | null;
  contactName: string | null;
  contactPhone: string | null;
  technicians: string[];
  notes: string | null;
}>;

export function parseWorkshopForm(source: Readonly<Record<string, unknown>>): { ok: true; value: WorkshopInput } | { ok: false; error: WorkshopError } {
  const name = text(source.name).replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 150) return { ok: false, error: "name" };
  const kind = source.kind;
  if (kind !== "internal" && kind !== "external") return { ok: false, error: "invalid" };
  const branchId = text(source.branchId);
  if (branchId && !UUID.test(branchId)) return { ok: false, error: "branch" };
  const address = text(source.address).replace(/\s+/g, " ");
  const contactName = text(source.contactName).replace(/\s+/g, " ");
  const contactPhone = formatPhone(text(source.contactPhone).replace(/\s+/g, " "));
  const notes = text(source.notes);
  if (address.length > 200 || contactName.length > 100 || notes.length > 2000) return { ok: false, error: "invalid" };
  if (contactPhone && !/^\+?[0-9 ()-]{6,20}$/.test(contactPhone)) return { ok: false, error: "phone" };
  const technicians = [...new Set(text(source.technicians).split(/[\n,،]+/).map((item) => item.replace(/\s+/g, " ").trim()).filter(Boolean))];
  if (technicians.length > 30 || technicians.some((item) => item.length > 100)) return { ok: false, error: "technicians" };
  // Company-owned (internal) workshops list at least one technician (prototype rule).
  if (kind === "internal" && technicians.length === 0) return { ok: false, error: "technicians" };
  return {
    ok: true,
    value: {
      name,
      kind,
      branchId: branchId || null,
      address: address || null,
      contactName: contactName || null,
      contactPhone: contactPhone || null,
      technicians,
      notes: notes || null,
    },
  };
}

/** Each workshop criterion is rated 1–10 (1–5 until 2026-12-22; migration 20261222220000 doubled stored ratings). */
export const WORKSHOP_RATING_MAX = 10;

export function parseRating(source: Readonly<Record<string, unknown>>): Rating | null {
  const values = RATING_CRITERIA.map((key) => Number(source[key]));
  if (values.some((value) => !Number.isInteger(value) || value < 1 || value > WORKSHOP_RATING_MAX)) return null;
  return { quality: values[0], speed: values[1], cost: values[2], service: values[3] };
}

/** Mean of the four criteria, one decimal. */
export function ratingScore(rating: Rating): number {
  return Math.round((RATING_CRITERIA.reduce((sum, key) => sum + rating[key], 0) / RATING_CRITERIA.length) * 10) / 10;
}

/** Mean score of several ratings, one decimal; null without ratings. */
export function averageScore(ratings: readonly Rating[]): number | null {
  if (ratings.length === 0) return null;
  return Math.round((ratings.reduce((sum, rating) => sum + ratingScore(rating), 0) / ratings.length) * 10) / 10;
}

export function workshopState(status: "active" | "inactive", pastDueOpenCards: number): WorkshopState {
  if (status === "inactive") return "inactive";
  return pastDueOpenCards > 0 ? "late" : "active";
}

export type WorkshopSummary = Readonly<{
  id: string;
  name: string;
  kind: WorkshopKind;
  status: "active" | "inactive";
  state: WorkshopState;
  branchId: string | null;
  branchName: string | null;
  address: string | null;
  contactName: string | null;
  contactPhone: string | null;
  technicians: string[];
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  hasGeofence: boolean;
  canEdit: boolean;
  /** Counts over the viewer's own cards. */
  openCards: number;
  vehiclesAtWorkshop: number;
  pastDueCards: number;
  ratingAverage: number | null;
  ratingCount: number;
  myRating: Rating | null;
}>;

export function searchWorkshops(workshops: readonly WorkshopSummary[], query: string, kind: string, state: string, tx: ContentText = AS_TYPED): WorkshopSummary[] {
  const needle = query.trim().toLowerCase();
  return workshops.filter((workshop) =>
    (!needle || [inBothLanguages(workshop.name, tx), inBothLanguages(workshop.branchName, tx), inBothLanguages(workshop.address, tx), workshop.contactName, workshop.contactPhone].filter(Boolean).join(" ").toLowerCase().includes(needle) || matchesPhone(needle, workshop.contactPhone))
    && (!kind || workshop.kind === kind)
    && (!state || workshop.state === state));
}

export type WorkshopPerformance = Readonly<{
  openCards: number;
  closedCards: number;
  totalCost: number;
  averageCost: number | null;
  averageDurationHours: number | null;
  vehiclesServed: number;
}>;

type PerformanceCard = Readonly<{
  vehicleId: string;
  stage: string;
  estimatedCost: number | null;
  actualCost: number | null;
  workshopEntryAt: string | null;
  openedAt: string;
  closedAt: string | null;
}>;

/** Cost uses the actual cost when recorded, else the estimate. Duration: workshop entry (or opening) to closing. */
export function workshopPerformance(cards: readonly PerformanceCard[]): WorkshopPerformance {
  const costs = cards.map((card) => card.actualCost ?? card.estimatedCost).filter((value): value is number => value !== null);
  const totalCost = Math.round(costs.reduce((sum, value) => sum + value, 0) * 100) / 100;
  const durations = cards
    .filter((card) => card.closedAt !== null)
    .map((card) => (Date.parse(card.closedAt!) - Date.parse(card.workshopEntryAt ?? card.openedAt)) / 3_600_000)
    .filter((hours) => Number.isFinite(hours) && hours >= 0);
  return {
    openCards: cards.filter((card) => card.stage !== "closed").length,
    closedCards: cards.filter((card) => card.stage === "closed").length,
    totalCost,
    averageCost: costs.length ? Math.round((totalCost / costs.length) * 100) / 100 : null,
    averageDurationHours: durations.length ? Math.round((durations.reduce((sum, value) => sum + value, 0) / durations.length) * 10) / 10 : null,
    vehiclesServed: new Set(cards.map((card) => card.vehicleId)).size,
  };
}
