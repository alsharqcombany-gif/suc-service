/**
 * Vehicle plates as typed in the segmented field (user request 2026-12-21): four digits, one per slot, and the
 * letters together in one slot. Stored as "4321 د م ر" (digits first, Arabic letters spaced) or "4321 DMR".
 */
export const PLATE_DIGITS = 4;
export const PLATE_LETTERS_MAX = 3;

/** Arabic-Indic and Persian digits as 0-9. */
const latinDigits = (value: string) => value.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 0xf));

/** The digits of `value`, as 0-9. */
export const plateDigits = (value: string) => latinDigits(value).replace(/\D/g, "");

/** The letters of `value` alone, uppercase, with keyboard variants of one Arabic letter made the same. */
export function plateLetters(value: string): string {
  return value
    .replace(/[^\p{L}]|ـ/gu, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/[يیئ]/g, "ى")
    .replace(/ک/g, "ك")
    .replace(/[ہھة]/g, "ه")
    .toUpperCase();
}

/** Splits a plate into its digits and letters, in either order; null when it is not one group of each. */
export function parsePlate(value: string): { digits: string; letters: string } | null {
  const groups = latinDigits(value).match(/\d+/g) ?? [];
  const letters = plateLetters(value);
  return groups.length === 1 && groups[0].length <= PLATE_DIGITS && letters ? { digits: groups[0], letters } : null;
}

/** The letters as shown and stored: Arabic letters spaced so they do not join, "ه" in its plate form "هـ". */
export function formatPlateLetters(value: string): string {
  const letters = plateLetters(value);
  return /\p{Script=Arabic}/u.test(letters) ? [...letters].map((letter) => (letter === "ه" ? "هـ" : letter)).join(" ") : letters;
}

export const formatPlate = (digits: string, letters: string) => `${digits} ${formatPlateLetters(letters)}`;

/** Equal for every spelling of the same plate ("4321 د م ر", "دمر 4321"); other plates compare as plain text. */
export function plateKey(value: string): string {
  const parts = parsePlate(value);
  return parts ? `${parts.digits} ${parts.letters}` : value.trim().replace(/\s+/g, " ").toUpperCase();
}
