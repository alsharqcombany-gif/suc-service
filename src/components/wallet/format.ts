import type { Locale } from "@/i18n/config";

/** Amounts in SAR with two decimals (bank amounts carry halalas). */
export function moneyFormatter(locale: Locale): (value: number) => string {
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: "SAR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (value: number) => money.format(value);
}

/** A quantity: up to two decimals, no trailing zeros. */
export function quantityFormatter(locale: Locale): (value: number) => string {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  return (value: number) => number.format(value);
}

/** The current month in Riyadh, YYYY-MM. */
export function riyadhMonth(now: number = Date.now()): string {
  return new Date(now + 3 * 3_600_000).toISOString().slice(0, 7);
}

/** A YYYY-MM month from the URL, not after the current one; null when absent or invalid. */
export function parseMonthParam(value: unknown, now: number = Date.now()): string | null {
  if (typeof value !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value) || value < "2020-01") return null;
  return value <= riyadhMonth(now) ? value : null;
}
