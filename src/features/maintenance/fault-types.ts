import { locales, type Locale } from "../../i18n/config";
import { riyadhDateKey } from "../reports/model";

/**
 * Fault categories of maintenance cards (user decisions 2026-12-13; table
 * `maintenance_fault_types`, migration 20261213180000). Pure, no I/O.
 *
 * - The Admin configures them on the Admin profile ("Fault categories"):
 *   the three built-in ones and any the Admin adds (names in ar, en, hi, ur).
 * - Each has a range of days and a default inside it. The days set a new
 *   card's expected completion date: the opening day (Asia/Riyadh) plus the
 *   days, at 23:59 Riyadh.
 * - Per category, the Admin lets the Maintenance Supervisor pick the days
 *   within the range, or not (the card then gets the default).
 * - Hidden categories cannot be chosen for new cards; only an added category
 *   that no card uses can be deleted.
 */

export const BUILTIN_FAULT_TYPES = ["periodic", "damage", "accident"] as const;
export type BuiltinFaultType = (typeof BUILTIN_FAULT_TYPES)[number];
/** A category key: a built-in one or `custom_<32 hex>` added by the Admin. */
export type FaultType = string;
export type FaultTypeNames = Readonly<Record<Locale, string>>;

/** Days limits (mirror of SQL `maintenance_fault_types_days`; 365 is also the extension limit). */
export const FAULT_DAYS_MIN = 1;
export const FAULT_DAYS_MAX = 365;
export const FAULT_TYPE_NAME_MIN = 2;
export const FAULT_TYPE_NAME_MAX = 60;

export type FaultCategory = Readonly<{
  key: FaultType;
  builtin: boolean;
  names: FaultTypeNames | null;
  minDays: number;
  maxDays: number;
  defaultDays: number;
  /** The Maintenance Supervisor picks the days (within the range) when creating a card. */
  supervisorChooses: boolean;
  hidden: boolean;
  updatedAt: string;
}>;

export type FaultDays = Readonly<{ minDays: number; maxDays: number; defaultDays: number; supervisorChooses: boolean }>;

export type FaultTypeError = "invalidKey" | "invalidNames" | "invalidDays" | "inUse" | "builtin" | "notFound" | "forbidden" | "failed";

const CUSTOM_KEY = /^custom_[0-9a-f]{32}$/;

export function isBuiltinFaultType(value: unknown): value is BuiltinFaultType {
  return typeof value === "string" && (BUILTIN_FAULT_TYPES as readonly string[]).includes(value);
}

export function isFaultTypeKey(value: unknown): value is FaultType {
  return isBuiltinFaultType(value) || (typeof value === "string" && CUSTOM_KEY.test(value));
}

/** A category's name in the reader's language: built-in names come from the app's translations. */
export function faultTypeLabel(key: FaultType, names: FaultTypeNames | null | undefined, locale: Locale, builtinNames: Readonly<Record<BuiltinFaultType, string>>): string {
  if (isBuiltinFaultType(key)) return builtinNames[key];
  return names?.[locale] ?? names?.ar ?? "—";
}

const wholeNumber = (value: unknown): number | null => {
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,3}$/.test(raw)) return null;
  return Number(raw);
};

/** Validates a category's days: whole numbers, 1–365, minimum ≤ default ≤ maximum. */
export function parseFaultDays(raw: unknown): { ok: true; value: FaultDays } | { ok: false; error: FaultTypeError } {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const minDays = wholeNumber(source.minDays);
  const maxDays = wholeNumber(source.maxDays);
  const defaultDays = wholeNumber(source.defaultDays);
  if (minDays === null || maxDays === null || defaultDays === null) return { ok: false, error: "invalidDays" };
  if (minDays < FAULT_DAYS_MIN || maxDays > FAULT_DAYS_MAX || minDays > maxDays || defaultDays < minDays || defaultDays > maxDays) return { ok: false, error: "invalidDays" };
  const chooses = source.supervisorChooses;
  return { ok: true, value: { minDays, maxDays, defaultDays, supervisorChooses: chooses === true || chooses === "on" || chooses === "true" } };
}

/** The four names of an added category: trimmed, single-spaced, 2–60 characters (mirror of SQL `worker_task_type_names_valid`). */
export function parseFaultTypeNames(raw: unknown): { ok: true; value: FaultTypeNames } | { ok: false; error: FaultTypeError } {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const names = {} as Record<Locale, string>;
  for (const locale of locales) {
    const value = source[locale];
    const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
    if (name.length < FAULT_TYPE_NAME_MIN || name.length > FAULT_TYPE_NAME_MAX) return { ok: false, error: "invalidNames" };
    names[locale] = name;
  }
  return { ok: true, value: names };
}

/**
 * The days a new card gets: the Supervisor's choice when the category allows
 * it (empty = the default), else the default. null = a choice outside the range.
 */
export function daysForNewCard(category: Pick<FaultCategory, "minDays" | "maxDays" | "defaultDays" | "supervisorChooses">, requested: unknown): number | null {
  if (!category.supervisorChooses) return category.defaultDays;
  const empty = requested === undefined || requested === null || (typeof requested === "string" && requested.trim() === "");
  if (empty) return category.defaultDays;
  const days = wholeNumber(requested);
  return days !== null && days >= category.minDays && days <= category.maxDays ? days : null;
}

/** The Riyadh calendar date `days` after the day of `now` (YYYY-MM-DD), for display. */
export function dueDateKey(now: number, days: number): string {
  return riyadhDateKey(now + days * 86_400_000);
}

/** The expected completion: 23:59 Asia/Riyadh on the day `days` after the day of `now` (UTC ISO). */
export function dueAfterDays(now: number, days: number): string {
  const [y, m, d] = dueDateKey(now, days).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 23 - 3, 59)).toISOString();
}

/** Built-in categories first in their usual order, then added ones oldest first. */
export function sortFaultCategories<T extends Pick<FaultCategory, "key" | "builtin">>(list: readonly T[], created: (item: T) => string): T[] {
  const order = (key: string) => (BUILTIN_FAULT_TYPES as readonly string[]).indexOf(key);
  return [...list].sort((a, b) => Number(b.builtin) - Number(a.builtin) || (a.builtin ? order(a.key) - order(b.key) : created(a).localeCompare(created(b))));
}

/** Filter choices: the built-in categories, then any added category the listed items use. */
export function faultTypeOptions(items: readonly Readonly<{ faultType: FaultType | null; faultTypeNames: FaultTypeNames | null }>[], locale: Locale, builtinNames: Readonly<Record<BuiltinFaultType, string>>): { value: FaultType; label: string }[] {
  const added = new Map<FaultType, FaultTypeNames | null>();
  for (const item of items) if (item.faultType && !isBuiltinFaultType(item.faultType)) added.set(item.faultType, item.faultTypeNames);
  return [
    ...BUILTIN_FAULT_TYPES.map((value) => ({ value, label: builtinNames[value] })),
    ...[...added].map(([value, names]) => ({ value, label: faultTypeLabel(value, names, locale, builtinNames) })).sort((a, b) => a.label.localeCompare(b.label, locale)),
  ];
}
