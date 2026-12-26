import { formatPhone, isCompleteSaudiPhone } from "../../lib/phone";
import { profileBranchRule, profileRequiresIdNumber, type SystemRoleKey } from "../../lib/roles";

export type AccountProfile = Readonly<{
  age: number;
  phone: string;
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

export type ProfileError = "missingFields" | "invalidAge" | "invalidPhone" | "invalidBranch" | "invalidShift" | "invalidIdNumber" | "failed" | "forbidden";

export function readAccountProfile(userMetadata: unknown): AccountProfile | null {
  if (!userMetadata || typeof userMetadata !== "object") return null;
  const profile = (userMetadata as Record<string, unknown>).profile;
  if (!profile || typeof profile !== "object") return null;

  const value = profile as Record<string, unknown>;
  // Reading stays lenient (any positive age, no ID number, branch, address or city) so a profile
  // saved before a rule does not lock its owner out; the rules are enforced whenever it is saved.
  if (
    typeof value.age !== "number" || !Number.isSafeInteger(value.age) || value.age < 1 ||
    typeof value.phone !== "string" || !isValidPhone(value.phone) ||
    typeof value.nationality !== "string" || !value.nationality.trim() ||
    typeof value.shift !== "string" || !value.shift.trim()
  ) return null;

  const optional = (key: string) => (typeof value[key] === "string" && value[key].trim() ? { [key]: value[key].trim() } : {});
  return {
    age: value.age,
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
export const PROFILE_FIELDS = ["age", "phone", "nationality", "address", "city", "branch", "shift", "idNumber"] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

/**
 * Why this value of one detail cannot be saved; null when it can. The other details are not looked at, so one that an
 * older profile lacks does not stop the rest from being saved. `branch` and `shift` are looked up on the server as well.
 */
export function profileFieldError(field: ProfileField, value: string, role: SystemRoleKey): ProfileError | null {
  const text = value.trim();
  switch (field) {
    case "age": return /^[0-9]{1,3}$/.test(text) && isAcceptedAge(Number(text)) ? null : "invalidAge";
    case "phone": return isValidPhone(formatPhone(text)) && isCompleteSaudiPhone(text) ? null : "invalidPhone";
    case "nationality": return !text ? "missingFields" : text.length > 80 ? "failed" : null;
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
  if (field === "age") return { ...profile, age: Number(text) };
  if (field === "phone") return { ...profile, phone: formatPhone(text) };
  if (field === "idNumber") return { ...profile, idNumber: text.replace(/\s/g, "") };
  if (field === "nationality" || text) return { ...profile, [field]: text };
  const next = { ...profile };
  delete next[field];
  return next;
}

type ProfileInput = { age: string; phone: string; nationality: string; address: string; city: string; branch: string; shift: string; idNumber: string };

/**
 * Validates a submitted profile for `role`: the branch is read only when the role has one to choose
 * (`required`, or `optional` and filled), and the ID number only when the role is asked for it.
 */
export function parseAccountProfile(input: ProfileInput, role: SystemRoleKey):
  | { profile: AccountProfile }
  | { error: ProfileError } {
  const ageText = input.age.trim();
  const phone = formatPhone(input.phone);
  const nationality = input.nationality.trim();
  const address = input.address.trim();
  const city = input.city.trim();
  const branchRule = profileBranchRule(role);
  const branch = branchRule === "none" ? "" : input.branch.trim();
  const shift = input.shift.trim();
  const needsId = profileRequiresIdNumber(role);
  const idNumber = needsId ? input.idNumber.replace(/\s/g, "") : "";
  if (!ageText || !phone || !nationality || !shift || (branchRule === "required" && !branch) || (needsId && !idNumber)) return { error: "missingFields" };

  // Digits only: Number() would otherwise accept "2e1", "0x14" or "18.0".
  const age = /^[0-9]{1,3}$/.test(ageText) ? Number(ageText) : NaN;
  if (!isAcceptedAge(age)) return { error: "invalidAge" };
  if (!isValidPhone(phone)) return { error: "invalidPhone" };
  if (needsId && !isValidIdNumber(idNumber)) return { error: "invalidIdNumber" };
  if (nationality.length > 80 || address.length > 200 || city.length > 120 || branch.length > 120 || shift.length > 120) return { error: "failed" };

  return { profile: {
    age, phone, nationality, shift,
    ...(address ? { address } : {}),
    ...(city ? { city } : {}),
    ...(branch ? { branch } : {}),
    ...(idNumber ? { idNumber } : {}),
  } };
}
