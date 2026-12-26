"use client";

import { useMemo } from "react";
import { birthDateChoices, birthDateParts, withBirthDatePart, type BirthDatePart } from "@/features/auth/birth-date";
import { birthDateRange } from "@/features/auth/profile";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

const PARTS: readonly BirthDatePart[] = ["day", "month", "year"];

/**
 * The date of birth as three lists: day, month by name, year (user request 2026-12-26: the browser's calendar needed
 * too many presses to reach a birth year). `value` and `name` carry YYYY-MM-DD (`birth-date.ts`); `id` is the first list.
 */
export function BirthDateSelect({ id, name, value, locale, messages, onChange }: Readonly<{ id: string; name: string; value: string; locale: Locale; messages: Messages; onChange: (value: string) => void }>) {
  const copy = messages.onboarding;
  const range = birthDateRange();
  const parts = birthDateParts(value);
  const choices = birthDateChoices(value, range);
  const monthNames = useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
    return Array.from({ length: 12 }, (_, month) => format.format(new Date(Date.UTC(2000, month, 1))));
  }, [locale]);
  return (
    // Going from one list to the next is not leaving the field, so an unfinished date is not refused yet.
    <div className="birth-date" role="group" aria-label={copy.birthDate} onBlur={(event) => { if (event.currentTarget.contains(event.relatedTarget)) event.stopPropagation(); }}>
      <input type="hidden" name={name} value={value} />
      {PARTS.map((part) => (
        <select key={part} id={part === "day" ? id : undefined} className={`input${parts[part] ? "" : " is-empty"}`} aria-label={copy.birthDateParts[part]} autoComplete={`bday-${part}`} value={parts[part]} onChange={(event) => onChange(withBirthDatePart(value, part, event.currentTarget.value, range))} required>
          <option value="" disabled>{copy.birthDateParts[part]}</option>
          {choices[part].map((item) => <option key={item} value={item}>{part === "month" ? monthNames[Number(item) - 1] : Number(item)}</option>)}
        </select>
      ))}
    </div>
  );
}
