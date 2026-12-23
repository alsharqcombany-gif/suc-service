import { isValidIdNumber } from "../auth/profile";

/**
 * Finding an iqama / national ID number in text read from a photo of the card. A scan is stricter
 * than typing: the number must also pass the check digit, so a single misread digit is refused
 * instead of being filled in.
 */

/** Arabic-Indic (٠-٩) and Persian/Urdu (۰-۹) digits as Western digits. */
export function toWesternDigits(text: string): string {
  return text.replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0));
}

/** The Luhn check digit carried by Saudi ID and iqama numbers. */
export function hasValidCheckDigit(value: string): boolean {
  let sum = 0;
  for (let index = 0; index < value.length; index += 1) {
    const digit = Number(value[index]) * (index % 2 === 0 ? 2 : 1);
    sum += digit > 9 ? digit - 9 : digit;
  }
  return sum % 10 === 0;
}

/** Every distinct number in the text that is a possible ID number: 10 digits, starts with 1 or 2, valid check digit. */
export function findIdNumbers(text: string): readonly string[] {
  const matches = toWesternDigits(text).match(/(?<![0-9/.-])[12](?: ?[0-9]){9}(?![0-9/.-])/g) ?? [];
  return [...new Set(matches.map((match) => match.replace(/ /g, "")))].filter((value) => isValidIdNumber(value) && hasValidCheckDigit(value));
}

/** The one ID number that the readings agree on; null when there is none or more than one (never guess). */
export function agreedIdNumber(readings: readonly string[]): string | null {
  const found = new Set(readings.flatMap(findIdNumbers));
  return found.size === 1 ? [...found][0] : null;
}
