export type AccountProfile = Readonly<{
  age: number;
  branch: string;
  shift: string;
}>;

export type ProfileError = "missingFields" | "invalidAge" | "failed" | "forbidden";

export function readAccountProfile(userMetadata: unknown): AccountProfile | null {
  if (!userMetadata || typeof userMetadata !== "object") return null;
  const profile = (userMetadata as Record<string, unknown>).profile;
  if (!profile || typeof profile !== "object") return null;

  const value = profile as Record<string, unknown>;
  if (
    typeof value.age !== "number" || !Number.isSafeInteger(value.age) || value.age < 1 ||
    typeof value.branch !== "string" || !value.branch.trim() ||
    typeof value.shift !== "string" || !value.shift.trim()
  ) return null;

  return { age: value.age, branch: value.branch.trim(), shift: value.shift.trim() };
}

export function parseAccountProfile(input: { age: string; branch: string; shift: string }):
  | { profile: AccountProfile }
  | { error: ProfileError } {
  const ageText = input.age.trim();
  const branch = input.branch.trim();
  const shift = input.shift.trim();
  if (!ageText || !branch || !shift) return { error: "missingFields" };

  const age = Number(ageText);
  if (!Number.isSafeInteger(age) || age < 1) return { error: "invalidAge" };
  if (branch.length > 120 || shift.length > 120) return { error: "failed" };

  return { profile: { age, branch, shift } };
}
