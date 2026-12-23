import { hasPermission, type Permission } from "../auth/permissions";
import { parsePlate, plateDigits, plateLetters, PLATE_DIGITS, PLATE_LETTERS_MAX } from "../vehicles/plate";
import type { Stage } from "../maintenance/model";
import type { TaskType, TaskTypeNames } from "../work/model";
import type { SystemRoleKey } from "../../lib/roles";

/**
 * Global search (user request 2026-12-23): the Admin searches everything; every other role only what
 * concerns its own work. Which kinds a role searches is decided here and applied on the server
 * (`server.ts`), which also limits each kind to the records the role's own pages show.
 */
export const SEARCH_KINDS = ["person", "branch", "vehicle", "card", "workshop", "trip", "task", "work", "vault", "wallet", "part", "ticket"] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

/** Kinds per role, in the order the results show them. Inventory is the Supervisor's only (user decision 2026-12-23). */
const ROLE_KINDS: Readonly<Record<SystemRoleKey, readonly SearchKind[]>> = {
  admin: ["person", "branch", "vehicle", "card", "trip", "task", "vault", "wallet", "ticket"],
  followup: ["vehicle", "card", "workshop", "person", "trip", "ticket"],
  applications: ["person", "trip", "ticket"],
  supervisor: ["card", "task", "workshop", "trip", "part", "wallet", "person", "ticket"],
  worker: ["task", "work", "trip", "person", "ticket"],
  driver: ["task", "trip", "person", "ticket"],
  carwash: ["work", "person", "ticket"],
  // The Developer's own console: accounts and the support desk.
  developer: ["person", "ticket"],
};

/** Any one of these permissions opens the kind, so a permission taken away also leaves the search. */
const KIND_PERMISSIONS: Readonly<Record<SearchKind, readonly Permission[]>> = {
  person: ["communications:manage"],
  branch: ["branches:manage"],
  vehicle: ["branches:manage", "fleet:view"],
  card: ["branches:manage", "fleet:view", "maintenance:manage"],
  workshop: ["fleet:view", "workshops:manage"],
  trip: ["tracking:manage", "trips:own"],
  task: ["tasks:assign", "tasks:assigned"],
  work: ["work:submit"],
  vault: ["vault:manage"],
  wallet: ["wallet:review", "wallet:own"],
  part: ["inventory:manage"],
  ticket: ["support:use"],
};

export function searchKindsFor(role: SystemRoleKey | null): SearchKind[] {
  if (!role) return [];
  return ROLE_KINDS[role].filter((kind) => KIND_PERMISSIONS[kind].some((permission) => hasPermission(role, permission)));
}

export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_LENGTH = 80;
/** Results shown per kind; one more is read to know whether others match. */
export const SEARCH_PER_KIND = 5;

/** A result. Text that needs the reader's language travels as keys (`role`, `stage`, `taskType`). */
export type SearchItem = Readonly<{
  kind: SearchKind;
  id: string;
  title: string | null;
  details: readonly string[];
  href: string;
  role?: SystemRoleKey | null;
  stage?: Stage;
  taskType?: TaskType | null;
  taskTypeNames?: TaskTypeNames | null;
}>;

export type SearchResults = Readonly<{
  items: readonly SearchItem[];
  /** Kinds with more matches than shown. */
  more: readonly SearchKind[];
  /** Kinds that could not be read. */
  failed: readonly SearchKind[];
}>;

const ARABIC_MARKS = /[\u0640\u064B-\u065F\u0670]/g;
const latinDigits = (value: string) => value.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 0xf));

/** Text as compared: one spelling per Arabic letter, 0-9 digits, lower case, single spaces. */
export function foldText(value: string): string {
  return latinDigits(value).replace(ARABIC_MARKS, "")
    .replace(/[أإآٱ]/g, "ا").replace(/[يیئ]/g, "ى").replace(/ک/g, "ك").replace(/[ہھة]/g, "ه").replace(/ؤ/g, "و")
    .toLowerCase().replace(/\s+/g, " ").trim();
}

/** The query as typed, trimmed and capped; null when it holds too few letters or digits to search for. */
export function cleanQuery(value: string | null | undefined): string | null {
  const query = (value ?? "").normalize("NFC").replace(/\s+/g, " ").trim().slice(0, SEARCH_MAX_LENGTH);
  return (query.match(/[\p{L}\p{N}]/gu) ?? []).length >= SEARCH_MIN_LENGTH ? query : null;
}

/** Only single characters with spaces between them, as plate letters are written. */
const isSpelledOut = (text: string) => /^\S(?: \S)+$/u.test(text) && text.split(" ").every((word) => [...word].length === 1);

/** Whether every word of the query is in the fields (any order: "أحمد سكاكا"). */
export function matchesText(query: string, fields: readonly (string | null | undefined)[]): boolean {
  const text = foldText(fields.filter(Boolean).join(" "));
  const folded = foldText(query);
  // Letters typed apart ("د م ر") are one phrase: on their own they would match nearly every name.
  return isSpelledOut(folded) ? text.includes(folded) : folded.split(" ").every((word) => text.includes(word));
}

/** Arabic letters written in more than one way: any one character stands for them in the database. */
const VARIANTS = /[اأإآٱىيیئهةہھكکوؤ]/;

/**
 * The query as an ILIKE pattern. Only letters, digits, spaces and the wildcards `_` and `%` ever reach it, so nothing
 * typed can change the filter it is placed in.
 */
export function likePattern(query: string): string {
  const characters = [...latinDigits(query).replace(ARABIC_MARKS, "")];
  // Letters with variants are loosened only when enough exact ones remain to narrow the search.
  const loose = characters.filter((character) => /[\p{L}\p{N}]/u.test(character) && !VARIANTS.test(character)).length >= 2;
  const spelledOut = isSpelledOut(query.trim());
  const body = characters.map((character) => {
    if (!/[\p{L}\p{M}\p{N}]/u.test(character)) return spelledOut ? " " : "%";
    return loose && VARIANTS.test(character) ? "_" : character;
  }).join("");
  return `%${body}%`.replace(/%{2,}/g, "%");
}

export type RecordCode = Readonly<{ kind: SearchKind | null; number: number }>;
const CODE_KINDS: Readonly<Record<string, SearchKind>> = { MC: "card", TR: "trip", VT: "vault", SA: "wallet" };

/** "MC-1001", "tr 12", "#7" or "1001": a record number, with its kind when the prefix names one. */
export function parseRecordCode(query: string): RecordCode | null {
  const match = /^(?:(mc|tr|vt|sa)[\s-]*|#\s*)?(\d{1,9})$/i.exec(latinDigits(query).trim());
  if (!match || Number(match[2]) === 0) return null;
  return { kind: match[1] ? CODE_KINDS[match[1].toUpperCase()] : null, number: Number(match[2]) };
}

export type PlateQuery = Readonly<{ digits: string; letters: string }>;

/** The query as (part of) a plate: up to four digits, up to three letters, or both in either order. */
export function plateQuery(query: string): PlateQuery | null {
  const full = parsePlate(query);
  if (full) return full.letters.length <= PLATE_LETTERS_MAX ? full : null;
  const digits = plateDigits(query);
  const letters = plateLetters(query);
  if (digits && letters) return null;
  if (digits ? digits.length > PLATE_DIGITS : letters.length === 0 || letters.length > PLATE_LETTERS_MAX) return null;
  return { digits, letters };
}

/** ILIKE pattern of a plate's letters, stored spaced or not; it may match more, so check with `plateMatches`. */
export function plateLettersPattern(letters: string): string {
  return `%${[...letters].map((letter) => (VARIANTS.test(letter) ? "_" : letter)).join("%")}%`;
}

export function plateMatches(plate: string, query: PlateQuery): boolean {
  return plateDigits(plate).includes(query.digits) && plateLetters(plate).includes(query.letters);
}
