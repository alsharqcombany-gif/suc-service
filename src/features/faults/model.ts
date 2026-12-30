import { locales, type Locale } from "../../i18n/config";
import { fillNames } from "../translation/model";

/**
 * Fault reports from a Worker's task, «اكتشاف عطل» (user request and decisions 2026-12-22; migration
 * 20261223140000). Pure, no I/O.
 *
 * - On the task in progress, "Fault detected" asks "Are you sure?", then the Worker picks a category, writes a
 *   description, and may add photos (up to FAULT_PHOTOS_MAX) or a voice recording.
 * - Categories are their own list (not the maintenance-card fault categories), managed by the Admin. Each sets the
 *   warning's level: critical = the Supervisor's alarm repeats until acknowledged; normal = one notification.
 * - Per task type, the Admin chooses: "transfer" (the task ends, transferred to maintenance, and the Worker is free)
 *   or "continue" (the task stays in progress).
 * - The Supervisor opens a maintenance card from the report by hand; the report then counts as handled.
 */

export const FAULT_LEVELS = ["critical", "normal"] as const;
export type FaultLevel = (typeof FAULT_LEVELS)[number];

export const FAULT_ACTIONS = ["transfer", "continue"] as const;
export type FaultAction = (typeof FAULT_ACTIONS)[number];
/** A task type nobody has set yet keeps the task going. */
export const DEFAULT_FAULT_ACTION: FaultAction = "continue";

export const FAULT_DESCRIPTION_MIN = 2;
export const FAULT_DESCRIPTION_MAX = 1000;
/** Mirror of the trigger `vehicle_fault_photos_limit`. */
export const FAULT_PHOTOS_MAX = 10;
export const FAULT_CATEGORY_NAME_MIN = 2;
export const FAULT_CATEGORY_NAME_MAX = 60;

export type FaultCategoryNames = Readonly<Record<Locale, string>>;

export type FaultReportCategory = Readonly<{ id: string; names: FaultCategoryNames; level: FaultLevel; hidden: boolean; updatedAt: string }>;

export type FaultError =
  | "invalidCategory" | "invalidNames" | "invalidLevel" | "invalidDescription" | "invalidVoice" | "voiceTooLarge"
  | "invalidFile" | "tooLarge" | "tooManyPhotos" | "notFound" | "notActive" | "noVehicle" | "onHold" | "alreadyReported"
  | "inUse" | "linked" | "wrongVehicle" | "forbidden" | "failed";

/** A report as the Supervisor (and the reporting Worker) reads it. */
export type FaultReport = Readonly<{
  id: string;
  vehicleId: string;
  plate: string | null;
  branchId: string;
  branch: string | null;
  reportId: string | null;
  /** The task's type and names (for its label). */
  taskType: string | null;
  taskTypeNames: Readonly<Record<Locale, string>> | null;
  reporter: string;
  categoryNames: FaultCategoryNames;
  level: FaultLevel;
  /** Null: recorded instead. */
  description: string | null;
  voiceUrl: string | null;
  /** There was a recording, but its file was deleted after 90 days (2026-12-24). */
  voiceGone?: boolean;
  photoUrls: string[];
  photoCount: number;
  transferred: boolean;
  /** Nobody was warned: the branch and the vehicle had no supervisor. */
  unassigned: boolean;
  cardId: string | null;
  cardNumber: number | null;
  /** The vehicle's maintenance card still open (one per vehicle): a new card cannot be opened, the report is linked to it instead. */
  openCard: Readonly<{ id: string; number: number }> | null;
  createdAt: string;
}>;

export function isFaultLevel(value: unknown): value is FaultLevel {
  return typeof value === "string" && (FAULT_LEVELS as readonly string[]).includes(value);
}

export function isFaultAction(value: unknown): value is FaultAction {
  return typeof value === "string" && (FAULT_ACTIONS as readonly string[]).includes(value);
}

/** The category's name in the reader's language (Arabic when missing). */
export function faultCategoryName(names: Partial<Record<Locale, string>> | null | undefined, locale: Locale): string {
  return names?.[locale] ?? names?.ar ?? "—";
}

const normalize = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");

/** Four names, each trimmed and single-spaced (mirror of SQL `worker_task_type_names_valid`). */
export function parseFaultCategoryNames(raw: unknown): { ok: true; value: FaultCategoryNames } | { ok: false; error: FaultError } {
  // Typed in one language at least; the rest take it and are translated automatically.
  const source: Record<string, unknown> = fillNames(raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {});
  const names = {} as Record<Locale, string>;
  for (const locale of locales) {
    const name = normalize(source[locale]);
    if (name.length < FAULT_CATEGORY_NAME_MIN || name.length > FAULT_CATEGORY_NAME_MAX) return { ok: false, error: "invalidNames" };
    names[locale] = name;
  }
  return { ok: true, value: names };
}

/** The description as stored: trimmed, 2–1000 characters (line breaks kept). `recorded`: it was spoken, and the recording takes the text's place (null). */
export function parseFaultDescription(raw: unknown, recorded = false): { ok: true; value: string | null } | { ok: false; error: FaultError } {
  if (recorded) return { ok: true, value: null };
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text.length < FAULT_DESCRIPTION_MIN || text.length > FAULT_DESCRIPTION_MAX) return { ok: false, error: "invalidDescription" };
  return { ok: true, value: text };
}

/** Database refusals of `vehicle_fault_report_create` and the photo trigger, by their message. */
export function faultErrorOf(message: string | undefined): FaultError | null {
  const match = /suc:([a-z_]+)/.exec(message ?? "");
  switch (match?.[1]) {
    case "not_found": return "notFound";
    case "not_active": return "notActive";
    case "no_vehicle": return "noVehicle";
    case "on_hold": return "onHold";
    case "category": return "invalidCategory";
    case "already_reported": return "alreadyReported";
    case "too_many_photos": return "tooManyPhotos";
    default: return null;
  }
}

/** Visible categories first, then by name in the reader's language. */
export function sortFaultCategories<T extends Pick<FaultReportCategory, "names" | "hidden">>(list: readonly T[], locale: Locale): T[] {
  return [...list].sort((a, b) => Number(a.hidden) - Number(b.hidden) || faultCategoryName(a.names, locale).localeCompare(faultCategoryName(b.names, locale), locale));
}

/** Critical reports first, then newest first. */
export function sortFaultReports<T extends Pick<FaultReport, "level" | "createdAt">>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => Number(b.level === "critical") - Number(a.level === "critical") || Date.parse(b.createdAt) - Date.parse(a.createdAt));
}
