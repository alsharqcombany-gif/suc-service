import { AS_TYPED, inBothLanguages, type ContentText } from "../translation/model";
import { isFaultTypeKey, type FaultType, type FaultTypeNames } from "./fault-types";

/**
 * Maintenance cards (pure, no I/O): workflow, form parsing, and list helpers.
 *
 * The workflow follows the Maintenance Officer prototype (user request,
 * 2026-12-06) and is enforced again by the database
 * (supabase/migrations/20261206310000_maintenance_workshops_trips.sql):
 * one step forward at a time, "on hold" from any open stage with a reason,
 * and a held card resumes at the stage it left or the one after it.
 */

export const STAGE_FLOW = ["detected", "to_workshop", "in_progress", "inspection", "cleaning", "returning", "closed"] as const;
export const STAGES = [...STAGE_FLOW, "on_hold"] as const;
export type Stage = (typeof STAGES)[number];
export type OpenStage = Exclude<Stage, "closed" | "on_hold">;
/** Stages in which the vehicle is on the road: to the workshop, or back to its branch. Entering one opens a trip. */
export const TRANSIT_STAGES: readonly Stage[] = ["to_workshop", "returning"];

export const HOLD_REASONS = ["financial_approval", "parts", "admin_approval", "resources", "other"] as const;
export type HoldReason = (typeof HOLD_REASONS)[number];

export type { BuiltinFaultType, FaultType, FaultTypeNames } from "./fault-types";

export const PRIORITIES = ["medium", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const TRANSPORT_OPTIONS = ["supervisor", "driver", "workshop"] as const;
export type Transport = (typeof TRANSPORT_OPTIONS)[number];

/** Stages in which a vehicle is physically at the workshop. */
export const AT_WORKSHOP_STAGES: readonly Stage[] = ["in_progress", "inspection", "cleaning"];

export const CARD_ERRORS = [
  "invalid", "plate", "branch", "description", "workshop", "technicians", "branch_mismatch", "vehicle_scope", "branch_scope",
  "open_card_exists", "not_found", "stale", "invalid_transition", "hold_reason", "inspection_required",
  "tasks_incomplete", "closed", "inspection", "task", "fault_type", "fault_days", "forbidden", "failed",
] as const;
export type CardError = (typeof CARD_ERRORS)[number];

export function isStage(value: unknown): value is Stage {
  return typeof value === "string" && (STAGES as readonly string[]).includes(value);
}

function isOneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

export function nextStage(stage: Stage): Stage | null {
  const index = STAGE_FLOW.indexOf(stage as (typeof STAGE_FLOW)[number]);
  return index < 0 || index >= STAGE_FLOW.length - 1 ? null : STAGE_FLOW[index + 1];
}

/** Stages a card may move to from where it is now (excluding staying put). */
export function allowedTransitions(stage: Stage, holdResumeStage: Stage | null): Stage[] {
  if (stage === "closed") return [];
  if (stage === "on_hold") {
    const resume = holdResumeStage && holdResumeStage !== "on_hold" && holdResumeStage !== "closed" ? holdResumeStage : "in_progress";
    const after = nextStage(resume);
    return after ? [resume, after] : [resume];
  }
  const next = nextStage(stage);
  return next ? [next, "on_hold"] : ["on_hold"];
}

export function canTransition(stage: Stage, holdResumeStage: Stage | null, next: Stage): boolean {
  return allowedTransitions(stage, holdResumeStage).includes(next);
}

/** Position in the flow for progress display (a held card shows where it stopped). */
export function stageProgress(stage: Stage, holdResumeStage: Stage | null): number {
  const effective = stage === "on_hold" ? holdResumeStage ?? "detected" : stage;
  const index = STAGE_FLOW.indexOf(effective as (typeof STAGE_FLOW)[number]);
  return index < 0 ? 0 : index / (STAGE_FLOW.length - 1);
}

/** Maps a database error message ("suc:<code>") to a card error. */
export function cardErrorFromDb(message: string | undefined | null): CardError | null {
  const match = /suc:([a-z_]+)/.exec(message ?? "");
  if (!match) return null;
  const code = match[1];
  return isOneOf(CARD_ERRORS, code) ? code : null;
}

// ── Form parsing ─────────────────────────────────────────────────────────────

type FieldSource = Readonly<Record<string, unknown>>;

const text = (value: unknown): string => (typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function optionalNumber(value: unknown, min: number, max: number): number | null | undefined {
  const raw = text(value);
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return undefined;
  return parsed;
}

/** `datetime-local` / `date` values are Saudi time (UTC+3, no daylight saving). */
export function parseLocalDateTime(value: unknown): string | null | undefined {
  const raw = text(value);
  if (!raw) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(raw);
  if (!match) return undefined;
  const [, y, m, d, hh = "00", mm = "00"] = match;
  const ms = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh) - 3, Number(mm));
  const check = new Date(ms + 3 * 3_600_000);
  if (check.getUTCFullYear() !== Number(y) || check.getUTCMonth() !== Number(m) - 1 || check.getUTCDate() !== Number(d)) return undefined;
  return new Date(ms).toISOString();
}

/** End of a Saudi calendar day, for "expected completion date". */
export function parseDueDate(value: unknown): string | null | undefined {
  const raw = text(value);
  if (!raw) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return undefined;
  const start = parseLocalDateTime(`${raw}T23:59`);
  return start;
}

/** Splits one technician per line (or comma), trims, de-duplicates. */
export function parseTechnicians(value: unknown): string[] | null {
  const names = text(value).split(/[\n,،]+/).map((name) => name.replace(/\s+/g, " ").trim()).filter(Boolean);
  const unique = [...new Set(names)];
  if (unique.length > 30 || unique.some((name) => name.length > 100)) return null;
  return unique;
}

export function normalizePlate(value: unknown): string {
  return text(value).replace(/\s+/g, " ").toUpperCase();
}

export type CardFormValues = Readonly<{
  plate: string;
  branchId: string;
  description: string;
  faultType: FaultType;
  priority: Priority;
  centerId: string | null;
  transportBy: Transport | null;
  expectedDurationHours: number | null;
  estimatedCost: number | null;
  workshopEntryAt: string | null;
  followUpAfterHours: number | null;
  dueAt: string | null;
  technicians: string[];
  notes: string | null;
}>;

export type ParseResult<T> = Readonly<{ ok: true; value: T } | { ok: false; error: CardError }>;

/**
 * Validates the card form. `requireVehicle` is false when editing (the plate
 * and branch of an existing card do not change).
 */
export function parseCardForm(source: FieldSource, options: { requireVehicle: boolean; internalCenterIds: ReadonlySet<string> }): ParseResult<CardFormValues> {
  const plate = normalizePlate(source.plate);
  const branchId = text(source.branchId);
  if (options.requireVehicle) {
    if (plate.length < 2 || plate.length > 20) return { ok: false, error: "plate" };
    if (!isUuid(branchId)) return { ok: false, error: "branch" };
  }
  const description = text(source.description);
  if (description.length < 2 || description.length > 4000) return { ok: false, error: "description" };
  const faultType = source.faultType;
  const priority = source.priority;
  if (!isFaultTypeKey(faultType)) return { ok: false, error: "fault_type" };
  if (!isOneOf(PRIORITIES, priority)) return { ok: false, error: "invalid" };
  const centerRaw = text(source.centerId);
  if (centerRaw && !isUuid(centerRaw)) return { ok: false, error: "workshop" };
  const transportRaw = text(source.transportBy);
  if (transportRaw && !isOneOf(TRANSPORT_OPTIONS, transportRaw)) return { ok: false, error: "invalid" };
  const duration = optionalNumber(source.expectedDurationHours, 0.5, 10000);
  const cost = optionalNumber(source.estimatedCost, 0, 9_999_999_999);
  const followUp = optionalNumber(source.followUpAfterHours, 1, 720);
  const entry = parseLocalDateTime(source.workshopEntryAt);
  const due = parseDueDate(source.dueAt);
  if (duration === undefined || cost === undefined || followUp === undefined || entry === undefined || due === undefined) return { ok: false, error: "invalid" };
  if (followUp !== null && !Number.isInteger(followUp)) return { ok: false, error: "invalid" };
  const technicians = parseTechnicians(source.technicians);
  if (technicians === null) return { ok: false, error: "technicians" };
  if (centerRaw && options.internalCenterIds.has(centerRaw) && technicians.length === 0) return { ok: false, error: "technicians" };
  const notes = text(source.notes);
  if (notes.length > 2000) return { ok: false, error: "invalid" };
  return {
    ok: true,
    value: {
      plate,
      branchId,
      description,
      faultType,
      priority,
      centerId: centerRaw || null,
      transportBy: (transportRaw || null) as Transport | null,
      expectedDurationHours: duration,
      estimatedCost: cost === null ? null : Math.round(cost * 100) / 100,
      workshopEntryAt: entry,
      followUpAfterHours: followUp,
      dueAt: due,
      technicians,
      notes: notes || null,
    },
  };
}

export type StageInput = Readonly<{ next: Stage; holdReason: HoldReason | null; holdNote: string | null; note: string | null }>;

export function parseStageInput(source: FieldSource): ParseResult<StageInput> {
  const next = source.next;
  if (!isStage(next)) return { ok: false, error: "invalid_transition" };
  const note = text(source.note);
  if (note.length > 1000) return { ok: false, error: "invalid" };
  if (next !== "on_hold") return { ok: true, value: { next, holdReason: null, holdNote: null, note: note || null } };
  const reason = source.holdReason;
  if (!isOneOf(HOLD_REASONS, reason)) return { ok: false, error: "hold_reason" };
  const holdNote = text(source.holdNote);
  if (holdNote.length > 300 || (reason === "other" && holdNote.length < 2)) return { ok: false, error: "hold_reason" };
  return { ok: true, value: { next, holdReason: reason, holdNote: holdNote || null, note: note || null } };
}

export type InspectionInput = Readonly<{ result: string; resolved: boolean; recurring: boolean; notes: string | null }>;

export function parseInspection(source: FieldSource): ParseResult<InspectionInput> {
  const result = text(source.result);
  const notes = text(source.notes);
  if (result.length < 2 || result.length > 2000 || notes.length > 2000) return { ok: false, error: "inspection" };
  const resolved = source.resolved === "yes" ? true : source.resolved === "no" ? false : null;
  const recurring = source.recurring === "yes" ? true : source.recurring === "no" ? false : null;
  if (resolved === null || recurring === null) return { ok: false, error: "inspection" };
  return { ok: true, value: { result, resolved, recurring, notes: notes || null } };
}

export function parseTaskTitle(value: unknown): string | null {
  const title = text(value).replace(/\s+/g, " ");
  return title.length >= 2 && title.length <= 200 ? title : null;
}

export function parseActualCost(value: unknown): number | null | undefined {
  const parsed = optionalNumber(value, 0, 9_999_999_999);
  return parsed === undefined || parsed === null ? parsed : Math.round(parsed * 100) / 100;
}

// ── List helpers ─────────────────────────────────────────────────────────────

export type CardSummary = Readonly<{
  id: string;
  number: number;
  title: string;
  plate: string;
  vehicleId: string;
  branchId: string;
  branchName: string;
  faultType: FaultType;
  /** Names of a category the Admin added (null for built-in ones). */
  faultTypeNames: FaultTypeNames | null;
  priority: Priority;
  stage: Stage;
  holdReason: HoldReason | null;
  holdNote: string | null;
  holdResumeStage: Stage | null;
  centerId: string | null;
  centerName: string | null;
  centerKind: "internal" | "external" | null;
  dueAt: string | null;
  workshopEntryAt: string | null;
  followUpAfterHours: number | null;
  estimatedCost: number | null;
  actualCost: number | null;
  openedAt: string;
  stageChangedAt: string;
  updatedAt: string;
  closedAt: string | null;
}>;

/**
 * When the card is next due for follow-up: the interval counts from the
 * latest stage change, or from workshop entry if that is later.
 */
export function nextFollowUpAt(card: Pick<CardSummary, "followUpAfterHours" | "stageChangedAt" | "workshopEntryAt" | "stage">): string | null {
  if (card.followUpAfterHours === null || card.stage === "closed") return null;
  const base = Math.max(Date.parse(card.stageChangedAt), card.workshopEntryAt ? Date.parse(card.workshopEntryAt) : 0);
  return new Date(base + card.followUpAfterHours * 3_600_000).toISOString();
}

/** An open card whose expected completion date has passed. */
export function isPastDue(card: Pick<CardSummary, "dueAt" | "stage">, now: number): boolean {
  return card.stage !== "closed" && card.dueAt !== null && Date.parse(card.dueAt) < now;
}

export type CardFilters = Readonly<{
  query: string;
  branchId: string;
  faultType: string;
  priority: string;
  centerId: string;
  stage: string;
}>;

export const EMPTY_FILTERS: CardFilters = { query: "", branchId: "", faultType: "", priority: "", centerId: "", stage: "" };

export function cardCode(number: number): string {
  return `MC-${number}`;
}

export function filterCards(cards: readonly CardSummary[], filters: CardFilters, tx: ContentText = AS_TYPED): CardSummary[] {
  const query = filters.query.trim().toLowerCase();
  return cards.filter((card) =>
    (!query || `${card.plate} ${cardCode(card.number)} ${card.number} ${inBothLanguages(card.centerName, tx)} ${inBothLanguages(card.title, tx)}`.toLowerCase().includes(query))
    && (!filters.branchId || card.branchId === filters.branchId)
    && (!filters.faultType || card.faultType === filters.faultType)
    && (!filters.priority || card.priority === filters.priority)
    && (!filters.centerId || card.centerId === filters.centerId)
    && (!filters.stage || (filters.stage === "open" ? card.stage !== "closed" : card.stage === filters.stage)));
}

export const CARD_SORTS = ["updated", "due", "priority", "number"] as const;
export type CardSort = (typeof CARD_SORTS)[number];

const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2 };

export function sortCards(cards: readonly CardSummary[], sort: CardSort): CardSummary[] {
  const copy = [...cards];
  const time = (value: string | null) => (value === null ? Number.POSITIVE_INFINITY : Date.parse(value));
  copy.sort((a, b) => {
    switch (sort) {
      case "due": return time(a.dueAt) - time(b.dueAt) || b.number - a.number;
      case "priority": return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      case "number": return b.number - a.number;
      default: return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    }
  });
  return copy;
}

export function paginate<T>(items: readonly T[], page: number, pageSize: number): { items: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  return { items: items.slice((current - 1) * pageSize, current * pageSize), page: current, pages };
}

export type CardStats = Readonly<{ active: number; atWorkshop: number; onHold: number; closed: number; pastDue: number }>;

export function cardStats(cards: readonly CardSummary[], now: number): CardStats {
  return {
    active: cards.filter((card) => card.stage !== "closed").length,
    atWorkshop: cards.filter((card) => AT_WORKSHOP_STAGES.includes(card.stage)).length,
    onHold: cards.filter((card) => card.stage === "on_hold").length,
    closed: cards.filter((card) => card.stage === "closed").length,
    pastDue: cards.filter((card) => isPastDue(card, now)).length,
  };
}
