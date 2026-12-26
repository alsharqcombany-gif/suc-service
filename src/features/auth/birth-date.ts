/**
 * A birth date chosen from three lists (day, month, year), kept as one text: YYYY-MM-DD, with the parts not chosen
 * yet left empty ("1996--" = only the year). Nothing chosen = "".
 */
export type BirthDatePart = "year" | "month" | "day";
type Parts = Readonly<Record<BirthDatePart, string>>;
type Range = Readonly<{ min: string; max: string }>;

export function birthDateParts(value: string): Parts {
  const [year = "", month = "", day = ""] = value.split("-");
  return { year, month, day };
}

const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => String(from + index).padStart(2, "0"));

/** What each list offers: only days that exist, and only dates within `range`. The newest year comes first. */
export function birthDateChoices(value: string, { min, max }: Range): Readonly<Record<BirthDatePart, readonly string[]>> {
  const { year, month } = birthDateParts(value);
  // Without a year, February keeps its 29th.
  const lastDay = month ? new Date(Date.UTC(Number(year || 2000), Number(month), 0)).getUTCDate() : 31;
  return {
    year: numbers(Number(min.slice(0, 4)), Number(max.slice(0, 4))).reverse(),
    month: numbers(1, 12).filter((item) => !year || (`${year}-${item}` >= min.slice(0, 7) && `${year}-${item}` <= max.slice(0, 7))),
    day: numbers(1, lastDay).filter((item) => !year || !month || (`${year}-${month}-${item}` >= min && `${year}-${month}-${item}` <= max)),
  };
}

/** `value` with one part chosen. A month or day that no longer exists beside it is emptied, to be chosen again. */
export function withBirthDatePart(value: string, part: BirthDatePart, choice: string, range: Range): string {
  const join = (parts: Parts) => (parts.year || parts.month || parts.day ? `${parts.year}-${parts.month}-${parts.day}` : "");
  let parts: Parts = { ...birthDateParts(value), [part]: choice };
  if (parts.month && !birthDateChoices(join(parts), range).month.includes(parts.month)) parts = { ...parts, month: "" };
  if (parts.day && !birthDateChoices(join(parts), range).day.includes(parts.day)) parts = { ...parts, day: "" };
  return join(parts);
}
