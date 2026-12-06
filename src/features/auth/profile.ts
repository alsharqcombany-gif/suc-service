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

export type ProfileError = "missingFields" | "invalidAge" | "invalidPhone" | "invalidBranch" | "failed" | "forbidden";

export function readAccountProfile(userMetadata: unknown): AccountProfile | null {
  if (!userMetadata || typeof userMetadata !== "object") return null;
  const profile = (userMetadata as Record<string, unknown>).profile;
  if (!profile || typeof profile !== "object") return null;

  const value = profile as Record<string, unknown>;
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

  const age = Number(ageText);
  if (!Number.isSafeInteger(age) || age < 1) return { error: "invalidAge" };
  if (!isValidPhone(phone)) return { error: "invalidPhone" };
  if (nationality.length > 80 || address.length > 200 || city.length > 120 || branch.length > 120 || shift.length > 120) return { error: "failed" };

  return { profile: { age, phone, nationality, address, city, branch, shift } };
}
