import type { SystemRoleKey } from "../../lib/roles";
import { monitorsTraveler, travelerRolesFor } from "../auth/permissions";

/**
 * Delay monitoring (pure, no I/O). User decisions 2026-12-13; the database
 * monitor (`supabase/migrations/20261213100000_delay_monitoring.sql`,
 * `delay_monitor_run`, every minute) is the source of truth for detection and
 * escalation. This module holds the shared types, the settings schema and
 * validation, and `thresholdsFor`, the same threshold rule as the SQL
 * `delay_thresholds` (used to preview settings; keep the two in step).
 *
 * Levels: L1 the responsible person (the vehicle's Maintenance Supervisor, or
 * whoever is on the trip), L2 the monitoring department, L3 Admin. Road incidents
 * start at L2. L2 of a maintenance delay is Follow-up; L2 of a road incident is
 * the department that monitors the traveler (2026-12-22): the Applications
 * Department for a Driver's trip, Follow-up for a Supervisor's or Worker's.
 */

export const MAINTENANCE_DELAY_TYPES = ["not_started", "stalled", "on_hold", "overdue"] as const;
export const ROAD_DELAY_TYPES = ["unplanned_stop", "route_deviation", "slow_driving", "overspeed"] as const;
export type MaintenanceDelayType = (typeof MAINTENANCE_DELAY_TYPES)[number];
export type RoadDelayType = (typeof ROAD_DELAY_TYPES)[number];
export type DelayType = MaintenanceDelayType | RoadDelayType;
export type DelayKind = "maintenance" | "road";
export type DelayStatus = "detected" | "acknowledged" | "resolved";
export type DelayLevel = 1 | 2 | 3;

/** Admin dashboard escalations (level 3) per batch: the first page and each "Load more" (2026-12-17). */
export const ESCALATIONS_PAGE_SIZE = 5;
/** The last escalation shown: the next page starts after it (longest at level 3 first, then by id). */
export type DelayCursor = Readonly<{ levelAt: string; id: string }>;
/** A page of delays; `total`: every match, when it was counted (first page only). */
export type DelayPage = Readonly<{ items: Delay[]; hasMore: boolean; total: number | null }>;
export type DelayResolution = "progress" | "closed" | "extension" | "cleared" | "manual" | "superseded";
export const DELAY_EVENT_KINDS = ["detected", "escalated", "paused", "resumed", "reason", "acknowledged", "note", "resolved"] as const;
export type DelayEventKind = (typeof DELAY_EVENT_KINDS)[number];

export const EXTENSION_REASONS = ["parts", "financial_approval", "admin_approval", "resources", "workshop", "other"] as const;
export type ExtensionReason = (typeof EXTENSION_REASONS)[number];
export type ExtensionStatus = "pending" | "approved" | "rejected";
/** Refusals of the database functions (`suc:<code>`). */
export type DelayWriteError = "not_found" | "closed" | "no_due" | "invalid_due" | "invalid" | "pending" | "own_request" | "decided" | "superseded" | "resolved";

export function isExtensionReason(value: unknown): value is ExtensionReason {
  return typeof value === "string" && (EXTENSION_REASONS as readonly string[]).includes(value);
}

export type Delay = Readonly<{
  id: string;
  kind: DelayKind;
  type: DelayType;
  level: DelayLevel;
  status: DelayStatus;
  paused: boolean;
  clockFrom: string;
  detectedAt: string;
  levelAt: string;
  responsibleId: string | null;
  responsible: string | null;
  reason: string | null;
  reasonBy: string | null;
  reasonAt: string | null;
  resolvedAt: string | null;
  resolution: DelayResolution | null;
  cardId: string | null;
  cardNumber: number | null;
  tripId: string | null;
  vehicleId: string | null;
  plate: string | null;
  branchId: string | null;
  branchName: string | null;
  /** Road incidents: the traveler's role on that trip (`trips.traveler_role`); null for maintenance delays or when unknown. */
  travelerRole: string | null;
}>;

export type DelayEvent = Readonly<{ id: number; kind: DelayEventKind; level: DelayLevel | null; actor: string | null; note: string | null; createdAt: string }>;

export type ExtensionRequest = Readonly<{
  id: string;
  cardId: string;
  cardNumber: number | null;
  plate: string | null;
  branchId: string | null;
  branchName: string | null;
  requestedById: string;
  requestedBy: string;
  reason: ExtensionReason;
  note: string | null;
  currentDueAt: string;
  requestedDueAt: string;
  status: ExtensionStatus;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  overridden: boolean;
  createdAt: string;
}>;

// ── Audience ────────────────────────────────────────────────────────────────

/**
 * The lowest level at which a role hears about any delay, or null (a database
 * pre-filter; `delayAudienceLevel` decides each delay): the monitoring
 * departments (Follow-up, Applications) from L2, Admin and Developer at L3.
 */
export function delayFloor(role: SystemRoleKey | null): 2 | 3 | null {
  switch (role) {
    case "followup":
    case "applications":
      return 2;
    case "admin":
    case "developer":
      return 3;
    default:
      return null;
  }
}

/**
 * The level from which a role hears about this delay by its role, or null:
 * Admin and Developer at L3 (every delay); Follow-up from L2 for maintenance
 * delays and for road incidents of the travelers it monitors (Supervisors,
 * Workers); the Applications Department from L2 for road incidents of Drivers
 * only (2026-12-22). A road incident whose traveler is unknown reaches Admin
 * only. The responsible person hears about their own delays from L1 whatever
 * their role (`hearsDelay`).
 */
export function delayAudienceLevel(role: SystemRoleKey | null, delay: Pick<Delay, "kind" | "travelerRole">): 2 | 3 | null {
  if (role === "admin" || role === "developer") return 3;
  if (delay.kind === "maintenance") return role === "followup" ? 2 : null;
  return delayFloor(role) === 2 && monitorsTraveler(travelerRolesFor(role), delay.travelerRole) ? 2 : null;
}

/** Whether a reader hears about this delay now. */
export function hearsDelay(readerId: string, role: SystemRoleKey | null, delay: Pick<Delay, "level" | "responsibleId" | "status" | "kind" | "travelerRole">): boolean {
  if (delay.status === "resolved") return false;
  if (delay.responsibleId === readerId) return true;
  const from = delayAudienceLevel(role, delay);
  return from !== null && delay.level >= from;
}

// ── Settings ────────────────────────────────────────────────────────────────

export type ThresholdBand = Readonly<{ maxPlanHours: number | null; l1: number; l2: number; l3: number }>;
export type LevelHours = Readonly<{ l1: number; l2: number; l3: number }>;

export type MaintenanceSettings = Readonly<{
  /** By plan length; the last band (maxPlanHours null) also applies to cards without a plan. */
  bands: readonly ThresholdBand[];
  /** Each threshold is at most this share (%) of the plan. */
  capsPercent: LevelHours;
  /** On hold: from the hold's start, own thresholds. */
  hold: LevelHours;
  /** Past the expected completion: L2 at once, L3 after this many hours. */
  overdueAdminHours: number;
  /** An undecided extension request reaches the Admin after this many hours. */
  extensionDecisionHours: number;
}>;

export type RoadSettings = Readonly<{
  stopMinutes: number;
  deviationMeters: number;
  deviationMinutes: number;
  slowKmh: number;
  slowMinutes: number;
  speedToleranceKmh: number;
  speedSeconds: number;
  criticalOverKmh: number;
  adminAfterMinutes: number;
}>;

export type DelaySettings = Readonly<{ maintenance: MaintenanceSettings; road: RoadSettings }>;

export const DEFAULT_DELAY_SETTINGS: DelaySettings = {
  maintenance: {
    bands: [{ maxPlanHours: 24, l1: 1, l2: 2, l3: 4 }, { maxPlanHours: null, l1: 24, l2: 48, l3: 96 }],
    capsPercent: { l1: 33.3333, l2: 66.6667, l3: 80 },
    hold: { l1: 24, l2: 48, l3: 96 },
    overdueAdminHours: 24,
    extensionDecisionHours: 24,
  },
  road: {
    stopMinutes: 10, deviationMeters: 1000, deviationMinutes: 2, slowKmh: 15, slowMinutes: 10,
    speedToleranceKmh: 10, speedSeconds: 60, criticalOverKmh: 30, adminAfterMinutes: 15,
  },
};

export const ROAD_SETTING_LIMITS: Readonly<Record<keyof RoadSettings, readonly [number, number]>> = {
  stopMinutes: [1, 240], deviationMeters: [100, 20000], deviationMinutes: [1, 60], slowKmh: [1, 60], slowMinutes: [1, 120],
  speedToleranceKmh: [0, 50], speedSeconds: [5, 600], criticalOverKmh: [5, 100], adminAfterMinutes: [1, 240],
};

const MAX_HOURS = 24 * 60; // 60 days
const MAX_BANDS = 6;

export type SettingsError = "bands" | "bandOrder" | "levels" | "caps" | "hold" | "overdue" | "decision" | "road";

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : null);
const hours = (value: unknown) => { const n = num(value); return n !== null && n > 0 && n <= MAX_HOURS ? Math.round(n * 100) / 100 : null; };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function levels(value: unknown): LevelHours | null {
  if (!isRecord(value)) return null;
  const l1 = hours(value.l1), l2 = hours(value.l2), l3 = hours(value.l3);
  return l1 !== null && l2 !== null && l3 !== null && l1 < l2 && l2 < l3 ? { l1, l2, l3 } : null;
}

/** Validates settings submitted by the Admin (or read from the database). */
export function parseDelaySettings(input: unknown): { ok: true; value: DelaySettings } | { ok: false; error: SettingsError } {
  if (!isRecord(input) || !isRecord(input.maintenance) || !isRecord(input.road)) return { ok: false, error: "bands" };
  const m = input.maintenance;
  if (!Array.isArray(m.bands) || m.bands.length === 0 || m.bands.length > MAX_BANDS) return { ok: false, error: "bands" };
  const bands: ThresholdBand[] = [];
  for (const [index, raw] of m.bands.entries()) {
    if (!isRecord(raw)) return { ok: false, error: "bands" };
    const last = index === m.bands.length - 1;
    const max = last ? null : hours(raw.maxPlanHours);
    if (!last && max === null) return { ok: false, error: "bands" };
    if (last && raw.maxPlanHours !== null && raw.maxPlanHours !== undefined && raw.maxPlanHours !== "") return { ok: false, error: "bands" };
    const previous = bands.at(-1)?.maxPlanHours;
    if (max !== null && previous != null && max <= previous) return { ok: false, error: "bandOrder" };
    const lv = levels(raw);
    if (!lv) return { ok: false, error: "levels" };
    bands.push({ maxPlanHours: max, ...lv });
  }
  const caps = isRecord(m.capsPercent) ? m.capsPercent : {};
  const cap = (value: unknown) => { const n = num(value); return n !== null && n > 0 && n <= 100 ? Math.round(n * 10000) / 10000 : null; };
  const c1 = cap(caps.l1), c2 = cap(caps.l2), c3 = cap(caps.l3);
  if (c1 === null || c2 === null || c3 === null || !(c1 < c2 && c2 < c3)) return { ok: false, error: "caps" };
  const hold = levels(m.hold);
  if (!hold) return { ok: false, error: "hold" };
  const overdueAdminHours = hours(m.overdueAdminHours);
  if (overdueAdminHours === null) return { ok: false, error: "overdue" };
  const extensionDecisionHours = hours(m.extensionDecisionHours);
  if (extensionDecisionHours === null) return { ok: false, error: "decision" };

  const road = {} as Record<keyof RoadSettings, number>;
  for (const [key, [min, max]] of Object.entries(ROAD_SETTING_LIMITS) as [keyof RoadSettings, readonly [number, number]][]) {
    const value = num(input.road[key]);
    if (value === null || value < min || value > max) return { ok: false, error: "road" };
    road[key] = Math.round(value);
  }
  return {
    ok: true,
    value: { maintenance: { bands, capsPercent: { l1: c1, l2: c2, l3: c3 }, hold, overdueAdminHours, extensionDecisionHours }, road },
  };
}

/** Settings read from the database; falls back to the defaults if the stored value is not valid. */
export function delaySettingsOrDefault(stored: unknown): DelaySettings {
  const parsed = parseDelaySettings(stored);
  return parsed.ok ? parsed.value : DEFAULT_DELAY_SETTINGS;
}

const MINUTE_H = 1 / 60;
const toMinute = (value: number) => Math.round(value * 60) / 60;

/**
 * Thresholds (hours since the clock started) for a plan length in hours, or
 * null without a plan: the first band covering the plan (the open band
 * without one), each capped at its share of the plan; strictly increasing.
 * Same rule as SQL `delay_thresholds`.
 */
export function thresholdsFor(settings: MaintenanceSettings, planHours: number | null): LevelHours {
  const sorted = [...settings.bands].sort((a, b) => (a.maxPlanHours ?? Infinity) - (b.maxPlanHours ?? Infinity));
  const band = planHours === null
    ? sorted[sorted.length - 1]
    : sorted.find((item) => item.maxPlanHours === null || planHours <= item.maxPlanHours) ?? sorted[sorted.length - 1];
  let { l1, l2, l3 } = band;
  if (planHours !== null && planHours > 0) {
    l1 = Math.min(l1, toMinute((planHours * settings.capsPercent.l1) / 100));
    l2 = Math.min(l2, toMinute((planHours * settings.capsPercent.l2) / 100));
    l3 = Math.min(l3, toMinute((planHours * settings.capsPercent.l3) / 100));
  }
  l1 = Math.max(l1, MINUTE_H);
  l2 = Math.max(l2, l1 + MINUTE_H);
  l3 = Math.max(l3, l2 + MINUTE_H);
  return { l1, l2, l3 };
}

/** Hours as days when whole-ish days, for labels: { value, unit }. */
export function durationParts(hoursValue: number): Readonly<{ value: number; unit: "minutes" | "hours" | "days" }> {
  if (hoursValue < 1) return { value: Math.round(hoursValue * 60), unit: "minutes" };
  if (hoursValue >= 24) return { value: Math.round((hoursValue / 24) * 10) / 10, unit: "days" };
  return { value: Math.round(hoursValue * 10) / 10, unit: "hours" };
}
