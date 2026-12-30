import type { Locale } from "@/i18n/config";

/** Display helpers for the maintenance, workshop, and trip screens. Times are shown in Saudi time. */

export const SAUDI_TIME_ZONE = "Asia/Riyadh";

/** Replaces `{name}` placeholders. */
export function fill(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match));
}

export function formatters(locale: Locale) {
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: SAUDI_TIME_ZONE });
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: SAUDI_TIME_ZONE });
  const time = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: SAUDI_TIME_ZONE });
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: "SAR", maximumFractionDigits: 0 });
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  return {
    dateTime: (iso: string | null | undefined) => (iso ? dateTime.format(new Date(iso)) : "—"),
    date: (iso: string | null | undefined) => (iso ? date.format(new Date(iso)) : "—"),
    time: (iso: string | null | undefined) => (iso ? time.format(new Date(iso)) : "—"),
    money: (value: number | null | undefined) => (value === null || value === undefined ? "—" : money.format(value)),
    number: (value: number) => number.format(value),
    /** "3 hours ago" style, falling back to the date after a week. */
    ago: (iso: string, now: number) => {
      const diff = Date.parse(iso) - now;
      const minutes = Math.round(diff / 60_000);
      if (Math.abs(minutes) < 60) return relative.format(minutes, "minute");
      const hours = Math.round(minutes / 60);
      if (Math.abs(hours) < 24) return relative.format(hours, "hour");
      const days = Math.round(hours / 24);
      return Math.abs(days) <= 7 ? relative.format(days, "day") : date.format(new Date(iso));
    },
  };
}

/** Value for a `datetime-local` input in Saudi time (UTC+3). */
export function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  return new Date(Date.parse(iso) + 3 * 3_600_000).toISOString().slice(0, 16);
}

/** Value for a `date` input in Saudi time. */
export function toDateInput(iso: string | null): string {
  return toLocalInput(iso).slice(0, 10);
}

/** A name with Arabic letters is read from the right even when it begins with a Latin word ("SUC تأجير سيارات"). */
export const nameDirection = (name: string): "rtl" | "auto" => (/[\u0600-\u06ff]/.test(name) ? "rtl" : "auto");
