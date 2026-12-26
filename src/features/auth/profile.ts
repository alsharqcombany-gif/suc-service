import { formatPhone, isCompleteSaudiPhone } from "../../lib/phone";
import { riyadhToday } from "../wallet/model";
import { isCountryCode } from "./countries";
import { profileBranchRule, profileRequiresIdNumber, type SystemRoleKey } from "../../lib/roles";

export type AccountProfile = Readonly<{
  /** Today's age from `birthDate`; for profiles saved before 2026-12-26, the age that was typed. */
  age: number;
  /** YYYY-MM-DD, chosen by day, month and year (user decision 2026-12-26). */
  birthDate?: string;
  phone: string;
  /** Country code chosen from `COUNTRY_CODES`; profiles saved before 2026-12-26 may hold typed text (`nationalityLabel` shows both). */
  nationality: string;
  /** Optional for everyone (user decision 2026-12-22). */
  address?: string;
  city?: string;
  /** None for roles that work across every branch, or an Admin who chose none (`profileBranchRule`). */
  branch?: string;
  /** Id of the selected `public.branches` row (profiles completed before branches were stored have none). */
  branchId?: string;
  shift: string;
  /** Iqama (starts with 2) or Saudi national ID (starts with 1): 10 digits; only roles that `profileRequiresIdNumber`. */
  idNumber?: string;
}>;

/** Accepted age range for every role, inclusive (v3 brief, 2026-12-15). */
export const MIN_ACCOUNT_AGE = 18;
export const MAX_ACCOUNT_AGE = 70;

/** True for a whole-number age within the accepted range. */
export function isAcceptedAge(age: number): boolean {
  return Number.isSafeInteger(age) && age >= MIN_ACCOUNT_AGE && age <= MAX_ACCOUNT_AGE;
}

/** Full years from a YYYY-MM-DD birth date to `today` (Riyadh); null when it is not a real, past date. */
export function ageFromBirthDate(birthDate: string, today: string = riyadhToday()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate) || birthDate > today) return null;
  const at = new Date(`${birthDate}T00:00:00Z`);
  // "2000-02-30" would otherwise roll over to March.
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== birthDate) return null;
  return Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4)) - (today.slice(5) < birthDate.slice(5) ? 1 : 0);
}

/** The age of a birth date within the accepted range, else null. */
function acceptedAge(birthDate: string): number | null {
  const age = ageFromBirthDate(birthDate);
  return age !== null && isAcceptedAge(age) ? age : null;
}

/** First and last birth dates offered: ages `MAX_ACCOUNT_AGE` down to `MIN_ACCOUNT_AGE`. */
export function birthDateRange(today: string = riyadhToday()): Readonly<{ min: string; max: string }> {
  const [year, month, day] = today.split("-").map(Number);
  const yearsAgo = (years: number, plusDays: number) => {
    // 29 February has no counterpart in most years: its last day of February is used.
    const lastDay = new Date(Date.UTC(year - years, month, 0)).getUTCDate();
    return new Date(Date.UTC(year - years, month - 1, Math.min(day, lastDay) + plusDays)).toISOString().slice(0, 10);
  };
  return { min: yearsAgo(MAX_ACCOUNT_AGE + 1, 1), max: yearsAgo(MIN_ACCOUNT_AGE, 0) };
}

export type ProfileError = "missingFields" | "invalidAge" | "invalidPhone" | "invalidBranch" | "invalidShift" | "invalidIdNumber" | "failed" | "forbidden";

export function readAccountProfile(userMetadata: unknown): AccountProfile | null {
  if (!userMetadata || typeof userMetadata !== "object") return null;
  const profile = (userMetadata as Record<string, unknown>).profile;
  if (!profile || typeof profile !== "object") return null;

  const value = profile as Record<string, unknown>;
  const birthDate = typeof value.birthDate === "string" ? value.birthDate : "";
  const age = ageFromBirthDate(birthDate) ?? value.age;
  // Reading stays lenient (any positive age, no ID number, branch, address or city) so a profile
  // saved before a rule does not lock its owner out; the rules are enforced whenever it is saved.
  if (
    typeof age !== "number" || !Number.isSafeInteger(age) || age < 1 ||
    typeof value.phone !== "string" || !isValidPhone(value.phone) ||
    typeof value.nationality !== "string" || !value.nationality.trim() ||
    typeof value.shift !== "string" || !value.shift.trim()
  ) return null;

  const optional = (key: string) => (typeof value[key] === "string" && value[key].trim() ? { [key]: value[key].trim() } : {});
  return {
    age,
    ...(ageFromBirthDate(birthDate) === null ? {} : { birthDate }),
    phone: formatPhone(value.phone),
    nationality: value.nationality.trim(),
    ...optional("address"),
    ...optional("city"),
    ...optional("branch"),
    ...(typeof value.branchId === "string" && value.branchId ? { branchId: value.branchId } : {}),
    shift: value.shift.trim(),
    ...optional("idNumber"),
  };
}

function isValidPhone(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  return /^\+?[0-9\s().-]+$/.test(value) && digits.length >= 7 && digits.length <= 15;
}

/** A Saudi national ID (starts with 1) or an iqama (starts with 2): exactly 10 Western digits. */
export function isValidIdNumber(value: string): boolean {
  return /^[12][0-9]{9}$/.test(value);
}

/** The details a person edits on the profile page, each saved by itself as it changes (user decision 2026-12-26). */
export const PROFILE_FIELDS = ["birthDate", "phone", "nationality", "address", "city", "branch", "shift", "idNumber"] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

/**
 * Why this value of one detail cannot be saved; null when it can. The other details are not looked at, so one that an
 * older profile lacks does not stop the rest from being saved. `branch` and `shift` are looked up on the server as well.
 */
export function profileFieldError(field: ProfileField, value: string, role: SystemRoleKey): ProfileError | null {
  const text = value.trim();
  switch (field) {
    case "birthDate": return !text ? "missingFields" : acceptedAge(text) === null ? "invalidAge" : null;
    case "phone": return isValidPhone(formatPhone(text)) && isCompleteSaudiPhone(text) ? null : "invalidPhone";
    case "nationality": return !text ? "missingFields" : isCountryCode(text) ? null : "failed";
    case "address": return text.length > 200 ? "failed" : null;
    case "city": return text.length > 120 ? "failed" : null;
    case "idNumber": return profileRequiresIdNumber(role) && isValidIdNumber(text.replace(/\s/g, "")) ? null : "invalidIdNumber";
    case "shift": return text && text.length <= 120 ? null : "invalidShift";
    case "branch": {
      const rule = profileBranchRule(role);
      return text.length <= 120 && (rule === "optional" || (rule === "required" && text)) ? null : "invalidBranch";
    }
  }
}

/** `profile` with one accepted detail (`profileFieldError`) replaced; an emptied address or city is removed. */
export function withProfileField(profile: AccountProfile, field: Exclude<ProfileField, "branch" | "shift">, value: string): AccountProfile {
  const text = value.trim();
  if (field === "birthDate") return { ...profile, birthDate: text, age: ageFromBirthDate(text) ?? profile.age };
  if (field === "phone") return { ...profile, phone: formatPhone(text) };
  if (field === "idNumber") return { ...profile, idNumber: text.replace(/\s/g, "") };
  if (field === "nationality" || text) return { ...profile, [field]: text };
  const next = { ...profile };
  delete next[field];
  return next;
}

type ProfileInput = { birthDate: string; phone: string; nationality: string; address: string; city: string; branch: string; shift: string; idNumber: string };

/**
 * Validates a submitted profile for `role`: the branch is read only when the role has one to choose
 * (`required`, or `optional` and filled), and the ID number only when the role is asked for it.
 */
export function parseAccountProfile(input: ProfileInput, role: SystemRoleKey):
  | { profile: AccountProfile }
  | { error: ProfileError } {
  const birthDate = input.birthDate.trim();
  const phone = formatPhone(input.phone);
  const nationality = input.nationality.trim();
  const address = input.address.trim();
  const city = input.city.trim();
  const branchRule = profileBranchRule(role);
  const branch = branchRule === "none" ? "" : input.branch.trim();
  const shift = input.shift.trim();
  const needsId = profileRequiresIdNumber(role);
  const idNumber = needsId ? input.idNumber.replace(/\s/g, "") : "";
  if (!birthDate || !phone || !nationality || !shift || (branchRule === "required" && !branch) || (needsId && !idNumber)) return { error: "missingFields" };

  const age = acceptedAge(birthDate);
  if (age === null) return { error: "invalidAge" };
  if (!isValidPhone(phone)) return { error: "invalidPhone" };
  if (needsId && !isValidIdNumber(idNumber)) return { error: "invalidIdNumber" };
  if (!isCountryCode(nationality) || address.length > 200 || city.length > 120 || branch.length > 120 || shift.length > 120) return { error: "failed" };

  return { profile: {
    // The age is stored too: a version deployed before birth dates reads only that.
    age, birthDate, phone, nationality, shift,
    ...(address ? { address } : {}),
    ...(city ? { city } : {}),
    ...(branch ? { branch } : {}),
    ...(idNumber ? { idNumber } : {}),
  } };
}
