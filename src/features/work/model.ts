import type { Locale } from "../../i18n/config";
import { riyadhDateKey } from "../reports/model";
import { plateKey } from "../vehicles/plate";
import type { HoldSummary } from "./holds";

/**
 * Worker tasks (work reports). User decisions 2026-12-07 (record work with a
 * photo, Follow-up approves or rejects once) and 2026-12-09 (start → finish
 * workflow, task types, per-type photo minimums, handover inspection, voice
 * descriptions). Schema: migrations 20261207090000 and 20261209100000.
 *
 * in_progress → pending (finished, waiting for review) → approved | rejected;
 * in_progress → cancelled. Reports recorded before 2026-12-09 have no start
 * time, no type, and one photo.
 */

/**
 * Built-in task types. Photography and inspection are part of these tasks,
 * not types of their own (user decision). Since 2026-12-09 the Admin can add
 * more types ("Tasks and Evaluations"); every type, built-in or added, is a
 * row of `worker_task_types` (migration 20261209140000).
 */
export const TASK_TYPES = ["standard_wash", "deep_wash", "vehicle_pickup", "vehicle_delivery", "vehicle_transfer", "refueling", "other"] as const;
export type BuiltinTaskType = (typeof TASK_TYPES)[number];
/** A built-in type or a type added by the Admin (`custom_<32 hex>`). */
export type TaskType = string;

const CUSTOM_TASK_TYPE = /^custom_[0-9a-f]{32}$/;

export function isBuiltinTaskType(value: string): value is BuiltinTaskType {
  return (TASK_TYPES as readonly string[]).includes(value);
}

/** A well-formed task type key (built-in or added); whether it exists is checked by the server. */
export function isTaskTypeKey(value: unknown): value is TaskType {
  return typeof value === "string" && (isBuiltinTaskType(value) || CUSTOM_TASK_TYPE.test(value));
}

/** Names of a type added by the Admin, one per language (entered by hand, user decision 2026-12-09). */
export type TaskTypeNames = Readonly<Record<Locale, string>>;
export const TASK_TYPE_NAME_MIN = 2;
export const TASK_TYPE_NAME_MAX = 60;

/**
 * Photos a task needs on each side: "before" (taken at start) and
 * "after" (taken at finish). Exactly this many, no fewer and no more (user
 * decision 2026-12-30, `photoLimit`); 0 = optional. Set per type (user decision
 * 2026-12-09): built-in types use MIN_PHOTOS on both sides, types added by
 * the Admin have their own; a task keeps the values it started with.
 */
export type PhotoMinimums = Readonly<{ before: number; after: number }>;

/** A task type as Workers choose it: built-in types have no stored names (translated in the app). */
export type TaskTypeOption = Readonly<{ key: TaskType; names: TaskTypeNames | null; minPhotos: PhotoMinimums; /** Target time in minutes; null = none. */ allottedMinutes: number | null; /** Readings the Worker gives, and when; absent = none. */ readings?: ReadingRule; /** Signed URL of the Admin's image; null = the built-in icon. */ imageUrl: string | null }>;

/** One of the Worker's own tasks, newest first in a list: what it was and on which vehicle. */
export type OwnHabit = Readonly<{ taskType: string | null; vehicleId: string | null }>;

/** How many of the last vehicles are moved to the front of the Start form. */
export const RECENT_VEHICLES = 4;

/** The last vehicles the Worker worked on first; the others keep their order. */
export function recentVehiclesFirst<T extends Readonly<{ id: string }>>(vehicles: readonly T[], habits: readonly OwnHabit[]): T[] {
  const byId = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle]));
  const recent = [...new Set(habits.map((habit) => habit.vehicleId))].flatMap((id) => (id !== null && byId.get(id)) || []).slice(0, RECENT_VEHICLES);
  const taken = new Set(recent.map((vehicle) => vehicle.id));
  return [...recent, ...vehicles.filter((vehicle) => !taken.has(vehicle.id))];
}

/** A task that keeps its vehicle from another of the same type on the same day. `at`: when it was created. */
export type TakenTask = Readonly<{ id: string; plate: string; taskType: string; at: string }>;

/** The plates (`plateKey`) that already have a task of this type today (Saudi day): not offered again (user request 2026-12-31). */
export function takenPlates(tasks: readonly TakenTask[], taskType: string, now: number): Set<string> {
  const today = riyadhDateKey(now);
  return new Set(tasks.filter((task) => task.taskType === taskType && riyadhDateKey(Date.parse(task.at)) === today).map((task) => plateKey(task.plate)));
}

/** The types the Worker does most first; the others, and equal ones, keep the usual order. */
export function usualTypesFirst<T extends Readonly<{ key: string }>>(types: readonly T[], habits: readonly OwnHabit[]): T[] {
  const times = new Map<string | null, number>();
  for (const { taskType } of habits) times.set(taskType, (times.get(taskType) ?? 0) + 1);
  return [...types].sort((a, b) => (times.get(b.key) ?? 0) - (times.get(a.key) ?? 0));
}

/** Display name: the app's translation for built-in types, the Admin's name in this language for added ones. */
/** Built-in wash types. */
const WASH_TASK_TYPES: readonly string[] = ["standard_wash", "deep_wash"];
/** A wash in any of the app's languages, in an Admin-added type's name. */
const WASH_WORDS = /غسيل|غسل|تنظيف|wash|clean|دھلائی|صفائی|धुलाई|सफ़ाई|सफाई/i;

/**
 * Whether a task type is a wash: the built-in wash types, or an Admin-added type whose name (in
 * any language) says wash or cleaning. A Car Wash account sees and starts only these
 * (user decision 2026-12-19).
 */
export function isWashTaskType(key: string, names: TaskTypeNames | null | undefined): boolean {
  if (WASH_TASK_TYPES.includes(key)) return true;
  if (isBuiltinTaskType(key)) return false;
  return Object.values(names ?? {}).some((name) => typeof name === "string" && WASH_WORDS.test(name));
}

export function taskTypeName(key: TaskType, names: TaskTypeNames | null | undefined, locale: Locale, builtinNames: Readonly<Record<BuiltinTaskType, string>>): string {
  if (isBuiltinTaskType(key)) return builtinNames[key];
  return names?.[locale] ?? names?.ar ?? "—";
}

/**
 * Photos needed on EACH side of a task, before (taken at start) and after
 * (taken at finish): 10 means 10 before + 10 after (user decision 2026-12-09).
 * Mirror of SQL `worker_task_min_photos`. 0 = optional; types added by the
 * Admin are optional.
 */
export const MIN_PHOTOS: Readonly<Record<BuiltinTaskType, number>> = {
  deep_wash: 10,
  vehicle_pickup: 10,
  vehicle_delivery: 10,
  standard_wash: 5,
  vehicle_transfer: 4,
  refueling: 1,
  other: 0,
};
export function minPhotos(type: TaskType | null): number {
  return type !== null && isBuiltinTaskType(type) ? MIN_PHOTOS[type] : 0;
}
/** Default minimums of a type when none are stored (reports recorded before per-type minimums). */
export function defaultPhotoMinimums(type: TaskType | null): PhotoMinimums {
  const min = minPhotos(type);
  return { before: min, after: min };
}

export type PhotoRuleCopy = Readonly<{ photoRule: string; photoRuleBeforeOnly: string; photoRuleAfterOnly: string; photoOptional: string }>;
/** The photo rule as a sentence: both sides, one side only, or optional. */
export function photoRuleText(min: PhotoMinimums, copy: PhotoRuleCopy, fill: (template: string, values: Record<string, string | number>) => string): string {
  if (min.before > 0 && min.after > 0) return fill(copy.photoRule, { before: min.before, after: min.after, total: min.before + min.after });
  if (min.before > 0) return fill(copy.photoRuleBeforeOnly, { count: min.before });
  if (min.after > 0) return fill(copy.photoRuleAfterOnly, { count: min.after });
  return copy.photoOptional;
}
/** Most photos per side (before / after) where they are optional, and the most a type can ask for. */
export const MAX_PHOTOS = 20;
/**
 * Most photos a side takes: the number the task asks for, so it holds exactly that many (user decision 2026-12-30);
 * MAX_PHOTOS where photos are optional. Mirror of SQL `worker_work_photos_guard_insert`.
 */
export function photoLimit(required: number | null): number {
  return required !== null && required > 0 ? required : MAX_PHOTOS;
}
export const PHOTO_PHASES = ["before", "after"] as const;
export type PhotoPhase = (typeof PHOTO_PHASES)[number];
/** What a stored photo is of: a side of the work, or the plate, the photo a task starts with (one, besides the number asked for; user request 2027-01-02). */
export type PhotoKind = PhotoPhase | "plate";
export const isPhotoKind = (value: unknown): value is PhotoKind => value === "plate" || (PHOTO_PHASES as readonly unknown[]).includes(value);
/** The parts of the car, in the order it is walked around (user design 2027-01-02). */
export const CAR_PARTS = ["front", "right", "back", "left", "inside"] as const;
export type CarPart = (typeof CAR_PARTS)[number];
/** What to photograph next, a suggestion only: nothing checks it. null: any photo, where fewer are asked than it takes to go around the car, or all parts are done. */
export function nextCarPart(count: number, required: number): CarPart | null {
  return required >= CAR_PARTS.length - 1 ? CAR_PARTS[count] ?? null : null;
}
/** The side to photograph now: "before" until it has its photos, then "after". */
export function sideToPhotograph(counts: Readonly<Record<PhotoPhase, number>>, min: PhotoMinimums): PhotoPhase {
  return counts.before < min.before ? "before" : "after";
}
/** Other Workers who took part in a task (same branch only). */
export const MAX_PARTICIPANTS = 10;
/** Car-wash staff who took part, by name (they have no accounts). */
export const MAX_CAR_WASH_NAMES = 10;
export const CAR_WASH_NAME_MAX = 80;

/** Vehicle handover: these types also record an inspection when finished. */
export const HANDOVER_TYPES: readonly BuiltinTaskType[] = ["vehicle_pickup", "vehicle_delivery"];
export function isHandover(type: TaskType | null): boolean {
  return type !== null && (HANDOVER_TYPES as readonly string[]).includes(type);
}
export const FUEL_LEVELS = ["empty", "quarter", "half", "three_quarters", "full"] as const;
export type FuelLevel = (typeof FUEL_LEVELS)[number];
export function isFuelLevel(value: unknown): value is FuelLevel {
  return (FUEL_LEVELS as readonly unknown[]).includes(value);
}

/**
 * Vehicle readings the Admin may ask for in any task type (user request 2026-12-27): the odometer, the fuel, the oil,
 * and any other the Admin adds by name, as a number or a level. Each one before the work (given at the start), after
 * it (given at the finish), on both sides, or, by default, not at all. A task keeps the rule it started with.
 * Migration 20261227190000. Levels use the fuel scale (empty … full).
 */
export const READINGS = ["odometer", "fuel", "oil"] as const;
export type Reading = (typeof READINGS)[number];
export const READING_TIMINGS = ["before", "after", "both"] as const;
export type ReadingTiming = (typeof READING_TIMINGS)[number];
export const CUSTOM_READING_KINDS = ["number", "level"] as const;
export type CustomReadingKind = (typeof CUSTOM_READING_KINDS)[number];
/** A reading the Admin added; its name is kept as typed and translated when shown. */
export type CustomReading = Readonly<{ id: string; name: string; kind: CustomReadingKind; timing: ReadingTiming }>;
export const CUSTOM_READING_ID = /^custom_[0-9a-f]{8}$/;
export const CUSTOM_READINGS_MAX = 10;
export const READING_NAME_MAX = 60;
/** Largest value of an added reading that is a number (up to two decimals). */
export const READING_NUMBER_MAX = 1_000_000_000;
/** A reading left out is not asked. */
export type ReadingRule = Readonly<Partial<Record<Reading, ReadingTiming>> & { custom?: readonly CustomReading[] }>;
/** By reading: "odometer", "fuel", "oil", or the id of an added one. */
export type ReadingValues = Readonly<Partial<Record<string, number | FuelLevel>>>;
export type TaskReadings = Readonly<Partial<Record<PhotoPhase, ReadingValues>>>;
/** `name`: of an added reading; null for the app's own, which it names itself. */
export type AskedReading = Readonly<{ key: string; kind: "odometer" | CustomReadingKind; name: string | null }>;

/** The readings asked on one side: the app's own in their fixed order, then the added ones. */
export function readingsAsked(rule: ReadingRule | null | undefined, phase: PhotoPhase): AskedReading[] {
  const asked = (timing: ReadingTiming | undefined) => timing === phase || timing === "both";
  return [
    ...READINGS.filter((reading) => asked(rule?.[reading])).map((key) => ({ key, kind: key === "odometer" ? "odometer" as const : "level" as const, name: null })),
    ...(rule?.custom ?? []).filter((reading) => asked(reading.timing)).map(({ id, kind, name }) => ({ key: id, kind, name })),
  ];
}

/** Those the finish form asks by themselves: the inspection of a handover already asks for the odometer and the fuel. */
export function finishReadingsAsked(rule: ReadingRule | null | undefined, taskType: TaskType | null): AskedReading[] {
  return readingsAsked(rule, "after").filter(({ key }) => !isHandover(taskType) || (key !== "odometer" && key !== "fuel"));
}

/** What was typed, by reading; checked by `takeReadings` once the rule is known. */
export type TypedReadings = Readonly<Record<string, string>>;
function typedReadings(value: unknown): TypedReadings {
  const entries = Object.entries(value && typeof value === "object" ? value : {});
  return Object.fromEntries(entries.filter(([key]) => (READINGS as readonly string[]).includes(key) || CUSTOM_READING_ID.test(key)).map(([key, typed]) => [key, text(typed)]));
}

const READING_ERRORS: Readonly<Record<string, WorkError>> = { odometer: "invalidOdometer", fuel: "invalidFuel", oil: "invalidOil" };

/** Exactly the readings asked (others are dropped); the first one missing or wrong is the error. */
export function takeReadings(typed: TypedReadings, asked: readonly AskedReading[]): { ok: true; value: ReadingValues } | { ok: false; error: WorkError } {
  const values: Record<string, number | FuelLevel> = {};
  for (const { key, kind } of asked) {
    const value = typed[key] ?? "";
    const valid = kind === "level" ? isFuelLevel(value)
      : kind === "odometer" ? /^\d{1,7}$/.test(value) && Number(value) <= ODOMETER_MAX
      : /^\d{1,10}(\.\d{1,2})?$/.test(value) && Number(value) <= READING_NUMBER_MAX;
    if (!valid) return { ok: false, error: READING_ERRORS[key] ?? "invalidReading" };
    values[key] = kind === "level" ? value as FuelLevel : Number(value);
  }
  return { ok: true, value: values };
}

export const CONDITION_ITEMS = ["exterior", "interior", "tires", "lights", "glass"] as const;
export type ConditionItem = (typeof CONDITION_ITEMS)[number];
export type ConditionValue = "ok" | "issue";
export type Inspection = Readonly<{ odometerKm: number; fuelLevel: FuelLevel; condition: Readonly<Record<ConditionItem, ConditionValue>>; damageNotes: string | null }>;

export const WORK_STATUSES = ["in_progress", "pending", "approved", "rejected", "recorded", "cancelled"] as const;
export type WorkStatus = (typeof WORK_STATUSES)[number];
/** Tasks sent to Follow-up for review. */
export const SUBMITTED_STATUSES = ["pending", "approved", "rejected"] as const satisfies readonly WorkStatus[];

export type WorkDecision = "approved" | "rejected";

export const TITLE_MAX = 150;
export const NOTES_MAX = 1000;
export const REVIEW_NOTE_MAX = 500;
export const DAMAGE_NOTES_MAX = 1000;
export const ODOMETER_MAX = 2_000_000;
/** Longest duration stored (the database allows 7 days). */
export const DURATION_MAX_MINUTES = 7 * 24 * 60;
export const VOICE_MAX_BYTES = 5 * 1024 * 1024;
export const VOICE_MAX_SECONDS = 180;

export type WorkError =
  | "invalidTaskType" | "invalidVehicle" | "vehicleRequired" | "invalidTitle"
  | "invalidVoice" | "voiceTooLarge" | "alreadyActive" | "activeTask" | "onHold" | "invalidParticipants" | "invalidCarWash" | "duplicateTask" | "invalidPlate" | "invalidBranch" | "plateOtherBranch"
  | "invalidFile" | "tooLarge" | "tooManyPhotos" | "beforePhotosRequired" | "photosRequired"
  | "invalidOdometer" | "odometerLower" | "invalidFuel" | "invalidOil" | "invalidReading" | "invalidCondition" | "invalidDamageNotes" | "invalidNotes"
  | "notFound" | "notActive" | "forbidden" | "failed";
export type ReviewError = "invalid" | "pointsRequired" | "starsRequired" | "notFound" | "alreadyReviewed" | "ownWork" | "forbidden" | "failed";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Value of the vehicle field meaning "add a vehicle" (plate and branch typed in the form). */
export const NEW_VEHICLE = "new";

/** A vehicle the Worker adds from the Start form; reused if the plate is already registered. */
export type NewVehicle = Readonly<{ plate: string; branchId: string }>;

export type StartInput = Readonly<{ taskType: TaskType; vehicleId: string | null; newVehicle: NewVehicle | null; title: string | null; participantIds: string[]; carWashNames: string[]; /** As typed; the server checks them against the type's rule. */ readings: TypedReadings }>;

/** A car-wash staff name as stored: trimmed and single-spaced (mirror of SQL `worker_car_wash_names_valid`). */
export function normalizeCarWashName(value: unknown): string {
  return text(value).replace(/\s+/g, " ");
}

/** Same normalization as maintenance cards and the SQL (`upper(btrim(regexp_replace(plate, '\s+', ' ')))`). */
export function normalizeVehiclePlate(value: unknown): string {
  return text(value).replace(/\s+/g, " ").toUpperCase();
}

/**
 * Validates the "Start" form. Every task is done on a vehicle, whatever its type, and the description
 * (written or recorded) is optional (user request 2026-12-26). A recording is checked separately.
 */
export function parseStartInput(raw: Readonly<Record<string, unknown>>): { ok: true; value: StartInput } | { ok: false; error: WorkError } {
  const type = text(raw.taskType);
  if (!isTaskTypeKey(type)) return { ok: false, error: "invalidTaskType" };

  const rawVehicle = text(raw.vehicleId);
  let newVehicle: NewVehicle | null = null;
  if (rawVehicle === NEW_VEHICLE) {
    const plate = normalizeVehiclePlate(raw.newPlate);
    if (plate.length < 2 || plate.length > 20) return { ok: false, error: "invalidPlate" };
    const branchId = text(raw.newBranchId).toLowerCase();
    if (!UUID.test(branchId)) return { ok: false, error: "invalidBranch" };
    newVehicle = { plate, branchId };
  }
  const vehicleId = newVehicle ? "" : rawVehicle;
  if (vehicleId && !UUID.test(vehicleId)) return { ok: false, error: "invalidVehicle" };
  if (!vehicleId && !newVehicle) return { ok: false, error: "vehicleRequired" };

  const title = text(raw.title).replace(/\s+/g, " ");
  if (title && (title.length < 2 || title.length > TITLE_MAX)) return { ok: false, error: "invalidTitle" };

  const rawParticipants = Array.isArray(raw.participantIds) ? raw.participantIds : [];
  const participantIds = [...new Set(rawParticipants.map((value) => text(value).toLowerCase()).filter(Boolean))];
  if (participantIds.length > MAX_PARTICIPANTS || participantIds.some((id) => !UUID.test(id))) return { ok: false, error: "invalidParticipants" };

  const rawCarWash = Array.isArray(raw.carWashNames) ? raw.carWashNames : [];
  const carWashNames = [...new Set(rawCarWash.map(normalizeCarWashName).filter(Boolean))];
  if (carWashNames.length > MAX_CAR_WASH_NAMES || carWashNames.some((name) => name.length < 2 || name.length > CAR_WASH_NAME_MAX)) return { ok: false, error: "invalidCarWash" };

  return { ok: true, value: { taskType: type, vehicleId: vehicleId ? vehicleId.toLowerCase() : null, newVehicle, title: title || null, participantIds, carWashNames, readings: typedReadings(raw.readings) } };
}

export type FinishInput = Readonly<{ notes: string | null; inspection: Inspection | null; /** As typed, with the odometer and fuel of a handover's inspection. */ readings: TypedReadings }>;

/** Validates the "Finish" form; handover types need the full inspection. */
export function parseFinishInput(raw: Readonly<Record<string, unknown>>, taskType: TaskType | null): { ok: true; value: FinishInput } | { ok: false; error: WorkError } {
  const notes = text(raw.notes);
  if (notes.length > NOTES_MAX) return { ok: false, error: "invalidNotes" };
  const readings = typedReadings(raw.readings);
  if (!isHandover(taskType)) return { ok: true, value: { notes: notes || null, inspection: null, readings } };

  const odometerText = text(raw.odometerKm);
  const odometerKm = Number(odometerText);
  if (!/^\d{1,7}$/.test(odometerText) || odometerKm > ODOMETER_MAX) return { ok: false, error: "invalidOdometer" };

  const fuelLevel = text(raw.fuelLevel);
  if (!(FUEL_LEVELS as readonly string[]).includes(fuelLevel)) return { ok: false, error: "invalidFuel" };

  const source = (raw.condition && typeof raw.condition === "object" ? raw.condition : {}) as Record<string, unknown>;
  const condition = {} as Record<ConditionItem, ConditionValue>;
  for (const item of CONDITION_ITEMS) {
    const value = source[item];
    if (value !== "ok" && value !== "issue") return { ok: false, error: "invalidCondition" };
    condition[item] = value;
  }

  const damageNotes = text(raw.damageNotes);
  if (damageNotes.length > DAMAGE_NOTES_MAX) return { ok: false, error: "invalidDamageNotes" };

  return { ok: true, value: { notes: notes || null, inspection: { odometerKm, fuelLevel: fuelLevel as FuelLevel, condition, damageNotes: damageNotes || null }, readings: { ...readings, odometer: odometerText, fuel: fuelLevel } } };
}

/**
 * A task closes by itself after this many times its time (user request 2026-12-29), pauses not counted. Display only:
 * the database holds the actual limit (`task_time_monitor_run`, migration 20261229120000).
 */
export const AUTO_CLOSE_TIMES = 3;

/** Finished within the allotted time (true), over it (false), or no target / not finished (null). */
export function finishedOnTime(report: Pick<WorkReport, "durationMinutes" | "allottedMinutes">): boolean | null {
  if (report.durationMinutes === null || report.allottedMinutes === null) return null;
  return report.durationMinutes <= report.allottedMinutes;
}

/**
 * Milliseconds left of a task's allotted time at `now`, 0 when it is over; null when the task has none. It stands still
 * during a pause, as the duration does (`durationMinutes`), so "late" here is late in the record too.
 */
export function timeLeftMs(report: Pick<WorkReport, "startedAt" | "allottedMinutes" | "holds">, now: number): number | null {
  if (report.startedAt === null || report.allottedMinutes === null) return null;
  const held = report.holds.entries.reduce((total, hold) => hold.status !== "granted" ? total
    : total + Math.max(0, Math.min(hold.until === null ? Infinity : Date.parse(hold.until), now) - Date.parse(hold.at)), 0);
  const allotted = report.allottedMinutes * 60_000;
  // A device clock that is behind never shows more than the whole time.
  return Math.min(allotted, Math.max(0, allotted - (now - Date.parse(report.startedAt) - held)));
}

/**
 * Milliseconds until a task still open closes by itself, 0 when that moment has come; null when it has no time. Mirror
 * of SQL `task_worked`: a pause is left out from the moment it was asked for until the higher-priority task it made
 * room for is done, and pauses that overlap count once.
 */
export function closesInMs(report: Pick<WorkReport, "startedAt" | "allottedMinutes" | "holds">, now: number): number | null {
  if (report.startedAt === null || report.allottedMinutes === null) return null;
  const start = Date.parse(report.startedAt);
  const time = (value: string | null) => value === null ? Infinity : Date.parse(value);
  const pauses = report.holds.entries.filter((hold) => hold.status === "granted")
    .map((hold) => [Math.max(start, Date.parse(hold.askedAt ?? hold.at)), Math.min(now, hold.roomUntil === undefined ? time(hold.until) : Math.max(time(hold.until), time(hold.roomUntil)))])
    .sort((a, b) => a[0] - b[0]);
  let counted = start;
  let paused = 0;
  for (const [from, until] of pauses) {
    paused += Math.max(0, until - Math.max(from, counted));
    counted = Math.max(counted, until);
  }
  const limit = report.allottedMinutes * AUTO_CLOSE_TIMES * 60_000;
  return Math.min(limit, Math.max(0, limit - (now - start - paused)));
}

/** Whole minutes from start to finish without the time on hold, at least 1, at most DURATION_MAX_MINUTES. */
export function durationMinutes(startedAt: string, finishedAt: number, heldMs = 0): number {
  const minutes = Math.ceil((finishedAt - Date.parse(startedAt) - heldMs) / 60_000);
  return Math.min(DURATION_MAX_MINUTES, Math.max(1, Number.isFinite(minutes) ? minutes : 1));
}

/** What a Worker writes while the task is in progress: notes only. The description given at the start never changes (user request 2026-12-21). */
export function parseTaskEdit(raw: Readonly<Record<string, unknown>>): { ok: true; value: { notes: string | null } } | { ok: false; error: WorkError } {
  const notes = text(raw.notes);
  if (notes.length > NOTES_MAX) return { ok: false, error: "invalidNotes" };
  return { ok: true, value: { notes: notes || null } };
}

export function parseDecision(value: unknown): WorkDecision | null {
  return value === "approved" || value === "rejected" ? value : null;
}

/**
 * Most points Follow-up gives one task (user decisions 2026-12-19: Follow-up
 * evaluates each approved task with 0–10 points, required on approval; the
 * points join the evaluation's task points). Stored in `followup_rating`.
 */
export const REVIEW_POINTS_MAX = 10;

/** Most points Follow-up gives one task for the "Follow-up points" criterion (stars until 2026-12-28), kept in `followup_stars`. */
export const REVIEW_STARS_MAX = 10;

/** Follow-up's 1–10 points for a task (`followup_stars`): a whole number; empty means none (null). */
export function parseReviewStars(value: unknown): { ok: true; value: number | null } | { ok: false } {
  if (value === undefined || value === null || value === "") return { ok: true, value: null };
  const stars = typeof value === "string" ? (/^(?:[1-9]|10)$/.test(value) ? Number(value) : null) : value;
  return typeof stars === "number" && Number.isInteger(stars) && stars >= 1 && stars <= REVIEW_STARS_MAX ? { ok: true, value: stars } : { ok: false };
}

/** Follow-up's points for a task: a whole number 0–10; empty means none (null). */
export function parseReviewRating(value: unknown): { ok: true; value: number | null } | { ok: false } {
  if (value === undefined || value === null || value === "") return { ok: true, value: null };
  const rating = typeof value === "string" ? (/^(?:\d|10)$/.test(value) ? Number(value) : null) : value;
  return typeof rating === "number" && Number.isInteger(rating) && rating >= 0 && rating <= REVIEW_POINTS_MAX ? { ok: true, value: rating } : { ok: false };
}

/** Optional reviewer note: trimmed, at most REVIEW_NOTE_MAX characters; empty means none. */
export function parseReviewNote(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false };
  const note = value.trim();
  if (note.length > REVIEW_NOTE_MAX) return { ok: false };
  return { ok: true, value: note || null };
}

export type WorkReport = Readonly<{
  id: string;
  /** Recorded without a connection: when it reached the system (its other times are when it was done). Reviewers only. */
  arrivedAt?: string;
  workerId: string;
  /** Description, written at the start and never changed; null when it was recorded (`voiceUrl`) or not given. */
  title: string | null;
  /** null for reports recorded before task types existed. */
  taskType: TaskType | null;
  /** Photos needed per side, as set for the type when the task started. */
  minPhotos: PhotoMinimums;
  /** For a type added by the Admin, its names when the task started (later renames never change them); null for built-in types. */
  taskTypeNames: TaskTypeNames | null;
  /** null for reports recorded before the start/finish workflow. */
  startedAt: string | null;
  /** null while in progress or cancelled. */
  durationMinutes: number | null;
  /** Target time copied from the type when the task started (migration 20261212090000); null = none. */
  allottedMinutes: number | null;
  completedAt: string | null;
  notes: string | null;
  vehicle: string | null;
  status: WorkStatus;
  reviewNote: string | null;
  /** 0–10 points Follow-up gave with the approval (migration 20261220120000); null when none. */
  followupRating: number | null;
  /** 1–10 stars Follow-up gave with the approval (migration 20261220130000); null when none. */
  followupStars: number | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  /** Short-lived signed URLs, oldest first: before the work (taken at start) and after it. Older reports have one "after" photo. */
  beforePhotoUrls: string[];
  afterPhotoUrls: string[];
  /** The photo of the plate the task started with (2027-01-02); none for tasks from before. */
  platePhotoUrls?: string[];
  /** Photos recorded on each side; the files are deleted 90 days after upload, so there can be fewer addresses. */
  photoCounts?: Readonly<{ before: number; after: number }>;
  /** Names of the other Workers who took part. */
  participants: string[];
  /** Car-wash staff who took part, by name. */
  carWashParticipants: string[];
  voiceUrl: string | null;
  /** Notes recorded instead of written (`notes`); null when none. */
  notesVoiceUrl: string | null;
  /** There was a recording, but its file was deleted after 90 days (2026-12-24). */
  voiceGone?: boolean;
  notesVoiceGone?: boolean;
  inspection: Inspection | null;
  /** The readings the task's type asked for when it started, and those given (2026-12-27); absent when none. */
  readingRule?: ReadingRule;
  readings?: TaskReadings;
  /** The paused task this one goes before (a higher-priority task, 2026-12-20); null otherwise. */
  interrupts: string | null;
  /** Pauses of the task: how many, how long, and what may happen next (2026-12-20). */
  holds: HoldSummary;
  /** Times the task went back to Follow-up after an appeal (2026-12-22); 0 or absent when never. */
  reopenedCount?: number;
  /** Closed by the system when three times its time ran out (2026-12-29); absent otherwise. */
  autoClosed?: boolean;
  /** Ended by a fault report as transferred to maintenance (stored cancelled, 2026-12-22); absent otherwise. */
  transferred?: boolean;
}>;

export type WorkerSummary = Readonly<{
  id: string; name: string; /** Address of the profile picture; none when absent. */ avatarUrl?: string | null; branch: string | null; pending: number; total: number;
  /** When the latest finished task was submitted, and when Follow-up last decided one (ISO); null when none. */
  lastSubmittedAt?: string | null; lastReviewedAt?: string | null;
}>;

/** Pending first (oldest first), then decided (newest decision first). */
export function sortForReview(reports: readonly WorkReport[]): WorkReport[] {
  return [...reports].sort((a, b) => {
    if ((a.status === "pending") !== (b.status === "pending")) return a.status === "pending" ? -1 : 1;
    if (a.status === "pending") return Date.parse(a.createdAt) - Date.parse(b.createdAt);
    return Date.parse(b.reviewedAt ?? b.createdAt) - Date.parse(a.reviewedAt ?? a.createdAt);
  });
}

/** A worker's latest activity: the newer of the last submission and the last decision (ms), or -Infinity. */
export function workerLastActivity(worker: WorkerSummary): number {
  const times = [worker.lastSubmittedAt, worker.lastReviewedAt].map((value) => (value ? Date.parse(value) : Number.NaN)).filter(Number.isFinite);
  return times.length > 0 ? Math.max(...times) : Number.NEGATIVE_INFINITY;
}

/**
 * Workers with work waiting first (latest submission first), then the rest by latest activity
 * (submission or decision, newest first), then those with nothing recorded by name (UI review 2026-12-22;
 * before: by pending count, then by name, so recent evaluations were buried in the alphabet).
 */
export function sortWorkers(workers: readonly WorkerSummary[], locale: string): WorkerSummary[] {
  const submitted = (worker: WorkerSummary) => (worker.lastSubmittedAt ? Date.parse(worker.lastSubmittedAt) : Number.NEGATIVE_INFINITY);
  const newer = (a: number, b: number) => (a === b ? 0 : b > a ? 1 : -1);
  return [...workers].sort((a, b) => Number(b.pending > 0) - Number(a.pending > 0)
    || (a.pending > 0 ? newer(submitted(a), submitted(b)) : newer(workerLastActivity(a), workerLastActivity(b)))
    || a.name.localeCompare(b.name, locale));
}

/** Everyone who took part besides the task's Worker: fellow Workers, then car-wash staff labelled with `carWashLabel` ("{name} · car wash"). */
export function participantNames(report: Pick<WorkReport, "participants" | "carWashParticipants">, carWashLabel: string): string[] {
  return [...report.participants, ...report.carWashParticipants.map((name) => carWashLabel.replace("{name}", name))];
}

/** When a task happened: its finish, else its start, else when it was recorded. */
export function taskTime(report: WorkReport): string {
  return report.completedAt ?? report.startedAt ?? report.createdAt;
}

export function isSubmitted(status: WorkStatus): boolean {
  return (SUBMITTED_STATUSES as readonly string[]).includes(status);
}

/** A finished task, including one recorded directly because its type needs no Follow-up review. */
export function isFinished(status: WorkStatus): boolean {
  return isSubmitted(status) || status === "recorded";
}

/** Tasks per batch on the Worker dashboard's "My tasks" card: the first batch and each "Load more" (2026-12-16). */
export const OWN_TASKS_PAGE = 5;

/** The same on the "My work" page: a few screens of rows; it used to draw up to 500 at once (2026-12-24). */
export const MY_WORK_PAGE = 40;

/** Tasks per batch on Follow-up's page of one Worker. It read the newest 500, so an older task awaiting review could not be reached (2026-12-24). */
export const REVIEW_PAGE = 40;

/** Where Follow-up's list of one Worker goes on: the last task shown (tasks awaiting review come first, then decided ones). */
export type ReviewCursor = Readonly<{ phase: "pending" | "decided"; at: string; id: string }>;

export function reviewCursor(report: Pick<WorkReport, "id" | "status" | "createdAt" | "reviewedAt">): ReviewCursor {
  return report.status === "pending" ? { phase: "pending", at: report.createdAt, id: report.id } : { phase: "decided", at: report.reviewedAt ?? report.createdAt, id: report.id };
}

/** Worker dashboard figures, each from the Worker's own reports in the database. */
export type WorkerDashboardData = Readonly<{
  /** Today's tasks (Saudi day): in progress and finished today, newest first, each once. */
  today: WorkReport[];
  /** Tasks finished today. */
  completedToday: number;
  /** Minutes of work finished today. */
  minutesToday: number;
  /** All-time counts by status. */
  counts: Readonly<Record<WorkStatus, number>>;
}>;

/**
 * Today's tasks without duplicates (by id), in progress first, then newest;
 * counts and minutes include only tasks finished today. A task the system closed was not completed: its minutes count, it does not.
 */
export function summarizeToday(reports: readonly WorkReport[], now: number): { today: WorkReport[]; completedToday: number; minutesToday: number } {
  const todayKey = riyadhDateKey(now);
  const unique = [...new Map(reports.filter((report) => report.status !== "cancelled").map((report) => [report.id, report])).values()]
    .sort((a, b) => Number(b.status === "in_progress") - Number(a.status === "in_progress") || Date.parse(taskTime(b)) - Date.parse(taskTime(a)));
  const finished = unique.filter((report) => isFinished(report.status) && report.completedAt && riyadhDateKey(Date.parse(report.completedAt)) === todayKey);
  return { today: unique, completedToday: finished.filter((report) => !report.autoClosed).length, minutesToday: finished.reduce((sum, report) => sum + (report.durationMinutes ?? 0), 0) };
}

export type WorkDay<T> = Readonly<{ key: string; when: "today" | "yesterday" | "earlier"; items: T[] }>;

/** Groups records by the Saudi day they happened (`timeOf`), newest day and newest record first; each record once. */
export function groupByDay<T extends { id: string }>(records: readonly T[], now: number, timeOf: (record: T) => string): WorkDay<T>[] {
  const today = riyadhDateKey(now);
  const yesterday = riyadhDateKey(now - 86_400_000);
  const days = new Map<string, T[]>();
  const unique = [...new Map(records.map((record) => [record.id, record])).values()].sort((a, b) => Date.parse(timeOf(b)) - Date.parse(timeOf(a)));
  for (const record of unique) {
    const key = riyadhDateKey(Date.parse(timeOf(record)));
    days.set(key, [...(days.get(key) ?? []), record]);
  }
  return [...days.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([key, list]) => ({ key, when: key === today ? "today" : key === yesterday ? "yesterday" : "earlier", items: list }));
}

/** Voice recording type from the file's own bytes; null when not a supported audio file. */
export function detectVoiceType(bytes: Uint8Array): { contentType: "audio/webm" | "audio/ogg" | "audio/mp4" | "audio/mpeg"; extension: string } | null {
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return { contentType: "audio/webm", extension: "webm" };
  if (bytes.length >= 4 && String.fromCharCode(...bytes.slice(0, 4)) === "OggS") return { contentType: "audio/ogg", extension: "ogg" };
  if (bytes.length >= 8 && String.fromCharCode(...bytes.slice(4, 8)) === "ftyp") return { contentType: "audio/mp4", extension: "m4a" };
  if (bytes.length >= 3 && (String.fromCharCode(...bytes.slice(0, 3)) === "ID3" || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))) return { contentType: "audio/mpeg", extension: "mp3" };
  return null;
}
