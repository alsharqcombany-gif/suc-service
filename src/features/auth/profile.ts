export type AccountProfile = Readonly<{
  age: number;
  phone: string;
  nationality: string;
  address: string;
  city: string;
  branch: string;
  /** Id of the selected `public.branches` row (profiles completed before branches were stored have none). */
  branchId?: string;
  shift: string;
}>;

/** Accepted age range for every role, inclusive (v3 brief, 2026-12-15). */
export const MIN_ACCOUNT_AGE = 18;
export const MAX_ACCOUNT_AGE = 70;

/** True for a whole-number age within the accepted range. */
export function isAcceptedAge(age: number): boolean {
  return Number.isSafeInteger(age) && age >= MIN_ACCOUNT_AGE && age <= MAX_ACCOUNT_AGE;
}

export type ProfileError = "missingFields" | "invalidAge" | "invalidPhone" | "invalidBranch" | "invalidShift" | "failed" | "forbidden";

export function readAccountProfile(userMetadata: unknown): AccountProfile | null {
  if (!userMetadata || typeof userMetadata !== "object") return null;
  const profile = (userMetadata as Record<string, unknown>).profile;
  if (!profile || typeof profile !== "object") return null;

  const value = profile as Record<string, unknown>;
  // Reading stays lenient (any positive age) so a profile saved before the 18–70 rule
  // does not lock its owner out; the range is enforced whenever the profile is saved.
  if (
    typeof value.age !== "number" || !Number.isSafeInteger(value.age) || value.age < 1 ||
    typeof value.phone !== "string" || !isValidPhone(value.phone) ||
    typeof value.nationality !== "string" || !value.nationality.trim() ||
    typeof value.address !== "string" || !value.address.trim() ||
    typeof value.city !== "string" || !value.city.trim() ||
    typeof value.branch !== "string" || !value.branch.trim() ||
    typeof value.shift !== "string" || !value.shift.trim()
  ) return null;

  return {
    age: value.age,
    phone: value.phone.trim(),
    nationality: value.nationality.trim(),
    address: value.address.trim(),
    city: value.city.trim(),
    branch: value.branch.trim(),
    ...(typeof value.branchId === "string" && value.branchId ? { branchId: value.branchId } : {}),
    shift: value.shift.trim(),
  };
}

function isValidPhone(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  return /^\+?[0-9\s().-]+$/.test(value) && digits.length >= 7 && digits.length <= 15;
}

export function parseAccountProfile(input: { age: string; phone: string; nationality: string; address: string; city: string; branch: string; shift: string }):
  | { profile: AccountProfile }
  | { error: ProfileError } {
  const ageText = input.age.trim();
  const phone = input.phone.trim();
  const nationality = input.nationality.trim();
  const address = input.address.trim();
  const city = input.city.trim();
  const branch = input.branch.trim();
  const shift = input.shift.trim();
  if (!ageText || !phone || !nationality || !address || !city || !branch || !shift) return { error: "missingFields" };

  // Digits only: Number() would otherwise accept "2e1", "0x14" or "18.0".
  const age = /^[0-9]{1,3}$/.test(ageText) ? Number(ageText) : NaN;
  if (!isAcceptedAge(age)) return { error: "invalidAge" };
  if (!isValidPhone(phone)) return { error: "invalidPhone" };
  if (nationality.length > 80 || address.length > 200 || city.length > 120 || branch.length > 120 || shift.length > 120) return { error: "failed" };

  return { profile: { age, phone, nationality, address, city, branch, shift } };
}
