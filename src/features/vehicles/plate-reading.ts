import { formatPlate, parsePlate, PLATE_DIGITS, PLATE_LETTERS_MAX } from "./plate";

/**
 * What a photo of a Saudi plate says (2027-01-02). The plate carries everything twice: in Arabic, and below it in
 * Latin digits and letters, which is the part that is read. Each Latin letter stands for one Arabic letter, under which it is printed.
 */
const ARABIC_OF: Readonly<Record<string, string>> = { A: "ا", B: "ب", J: "ح", D: "د", R: "ر", S: "س", X: "ص", T: "ط", E: "ع", G: "ق", K: "ك", L: "ل", Z: "م", N: "ن", H: "ه", U: "و", V: "ى" };
const LATIN_OF = Object.fromEntries(Object.entries(ARABIC_OF).map(([latin, arabic]) => [arabic, latin]));

/** One reading: the digits, and the Latin letters as printed from left to right; "" when they were not read. */
export type PlateReading = Readonly<{ digits: string; letters: string }>;

/** Characters that make a plate of fewer than four digits. */
const ENOUGH = 4;

/** Whether nothing else stands where another digit, or letter, would be (`plate-row.ts`). */
export type WholeRow = Readonly<{ allDigits: boolean; allLetters: boolean }>;

/**
 * What was read of the digits and of the letters, or null when the digits are not whole. Fewer than four digits are a
 * plate of its own ("666 ح ن ك"), so they count only with their letters, when none can be missing, and when there is enough to read: two marks alone are
 * found on any car.
 */
export function readingOf(digits: string, letters: string, { allDigits, allLetters }: WholeRow): PlateReading | null {
  if (!allDigits || digits === "" || digits.length > PLATE_DIGITS || !/^\d+$/.test(digits)) return null;
  const whole = allLetters && letters !== "" && letters.length <= PLATE_LETTERS_MAX && [...letters].every((letter) => letter in ARABIC_OF);
  return digits.length === PLATE_DIGITS || (whole && digits.length + letters.length >= ENOUGH) ? { digits, letters: whole ? letters : "" } : null;
}

/** Without the readings that are only a part of another one: "805 URA" beside "4805 URA" missed a digit. */
function wholeOnes(readings: readonly PlateReading[]): readonly PlateReading[] {
  return readings.filter(({ digits, letters }) => !readings.some((other) => other.digits.length > digits.length && other.letters === letters && other.digits.includes(digits)));
}

/** The Latin letters of a stored plate as they are printed on it, left to right. Arabic is read the other way. */
function printedLetters(letters: string): string {
  return /\p{Script=Arabic}/u.test(letters) ? [...letters].reverse().map((letter) => LATIN_OF[letter] ?? "?").join("") : letters;
}

/**
 * The one vehicle these readings name, or null when it is not certain: the same four digits, and letters that do not
 * say otherwise. Without letters the digits must belong to one vehicle only.
 */
export function vehicleRead<T extends Readonly<{ plate: string }>>(readings: readonly PlateReading[], vehicles: readonly T[]): T | null {
  const named = new Set<T>();
  for (const { digits, letters } of wholeOnes(readings)) {
    const same = vehicles.filter((vehicle) => parsePlate(vehicle.plate)?.digits === digits);
    const exact = letters ? same.filter((vehicle) => printedLetters(parsePlate(vehicle.plate)!.letters) === letters) : same;
    if (exact.length === 1) named.add(exact[0]);
  }
  return named.size === 1 ? [...named][0] : null;
}

/** The plate to offer for checking when it is no known vehicle: the reading seen most, whole ones only; "" when none. */
export function plateRead(readings: readonly PlateReading[]): string {
  const times = new Map<string, number>();
  for (const { digits, letters } of wholeOnes(readings)) {
    if (!letters) continue;
    const plate = formatPlate(digits, [...letters].reverse().map((letter) => ARABIC_OF[letter]).join(""));
    times.set(plate, (times.get(plate) ?? 0) + 1);
  }
  return [...times].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}
