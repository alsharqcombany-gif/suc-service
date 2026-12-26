import { formatPhone } from "../../lib/phone";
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
