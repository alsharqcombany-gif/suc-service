"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { fill } from "@/components/fleet/format";
import { formatPlate, formatPlateLetters, parsePlate, PLATE_DIGITS, PLATE_LETTERS_MAX, plateDigits, plateLetters } from "@/features/vehicles/plate";
import type { FleetMessages } from "@/i18n/types";

const SLOTS = Array.from({ length: PLATE_DIGITS }, (_, index) => index);

/**
 * Plate number in every form (user request 2026-12-21): four slots of one digit each, typed right to left, then one slot for the letters.
 * Typing moves to the next slot, Backspace in an empty slot to the previous one, and a pasted or suggested whole
 * plate fills every slot. `name` sends the composed plate with the form; `onChange` gets it too, "" while incomplete.
 * To clear it, change its `key`. It holds several inputs, so do not wrap it in a `<label>`.
 */
export function PlateInput({ id, name, label, copy, defaultValue = "", suggestions = [], onChange, describedBy, autoFocus }: Readonly<{
  /** Given to the first digit, for a `<label htmlFor>`. */
  id?: string;
  name?: string;
  label: string;
  copy: FleetMessages["plateInput"];
  defaultValue?: string;
  /** Registered plates offered while typing. */
  suggestions?: readonly string[];
  onChange?: (plate: string) => void;
  describedBy?: string;
  autoFocus?: boolean;
}>) {
  const listId = useId();
  const initial = parsePlate(defaultValue);
  const [digits, setDigits] = useState<string[]>(() => SLOTS.map((index) => initial?.digits[index] ?? ""));
  const [letters, setLetters] = useState(() => (initial ? formatPlateLetters(initial.letters) : ""));
  const inputs = useRef<(HTMLInputElement | null)[]>([]);

  const compose = (slots: readonly string[], text: string) => (slots.every(Boolean) && plateLetters(text) ? formatPlate(slots.join(""), text) : "");
  const focus = (index: number) => { inputs.current[index]?.focus(); inputs.current[index]?.select(); };

  function update(slots: string[], text: string) {
    setDigits(slots);
    setLetters(text);
    onChange?.(compose(slots, text));
  }

  /** A whole plate pasted or picked from the suggestions, in any slot. */
  function fillWhole(value: string): boolean {
    const whole = parsePlate(value);
    if (!whole || whole.digits.length !== PLATE_DIGITS) return false;
    update([...whole.digits], formatPlateLetters(whole.letters.slice(0, PLATE_LETTERS_MAX)));
    focus(PLATE_DIGITS);
    return true;
  }

  function changeDigit(index: number, value: string) {
    if (fillWhole(value)) return;
    let typed = plateDigits(value);
    // One more digit typed in a filled slot replaces it; several (pasted) fill the slots that follow.
    if (typed.length === 2 && digits[index]) typed = typed.replace(digits[index], "");
    const slots = [...digits];
    if (!typed) {
      if (value !== "") return;
      slots[index] = "";
      return update(slots, letters);
    }
    const added = [...typed].slice(0, PLATE_DIGITS - index);
    added.forEach((digit, offset) => { slots[index + offset] = digit; });
    update(slots, letters);
    focus(index + added.length);
  }

  function changeLetters(value: string) {
    if (fillWhole(value)) return;
    // Left as typed until the slot loses focus, so phone keyboards are not interrupted; only what cannot be in a plate is dropped.
    const clean = plateLetters(value);
    update(digits, clean.length > PLATE_LETTERS_MAX ? formatPlateLetters(clean.slice(0, PLATE_LETTERS_MAX)) : value.replace(/[^\p{L}ـ ]/gu, ""));
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>, index: number) {
    const empty = event.currentTarget.value === "";
    if (event.key === "Backspace" && empty && index > 0) {
      event.preventDefault();
      update(digits.map((digit, slot) => (slot === index - 1 ? "" : digit)), letters);
      focus(index - 1);
    } else if (index < PLATE_DIGITS && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      // The digits are typed right to left in every language (user request 2026-12-22): the first slot is the rightmost.
      const next = index + (event.key === "ArrowLeft" ? 1 : -1);
      if (next < 0 || next >= PLATE_DIGITS) return;
      event.preventDefault();
      focus(next);
    }
  }

  const number = digits.join("");
  const sameNumber = number.length === PLATE_DIGITS ? suggestions.map(parsePlate).filter((plate) => plate?.digits === number) : [];

  return (
    <div className="plate-input" role="group" aria-label={label} aria-describedby={describedBy}>
      <div className="plate-digits" dir="rtl">
        {SLOTS.map((index) => (
          <input
            key={index}
            id={index === 0 ? id : undefined}
            ref={(node) => { inputs.current[index] = node; }}
            className="input plate-digit"
            inputMode="numeric"
            autoComplete="off"
            required
            autoFocus={autoFocus && index === 0}
            aria-label={fill(copy.digit, { n: index + 1 })}
            list={index === 0 && suggestions.length > 0 ? `${listId}-plates` : undefined}
            value={digits[index]}
            onChange={(event) => changeDigit(index, event.currentTarget.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            onFocus={(event) => event.currentTarget.select()}
          />
        ))}
      </div>
      <input
        ref={(node) => { inputs.current[PLATE_DIGITS] = node; }}
        className="input plate-letters"
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        required
        dir="auto"
        placeholder={copy.letters}
        aria-label={copy.letters}
        list={sameNumber.length > 0 ? `${listId}-letters` : undefined}
        value={letters}
        onChange={(event) => changeLetters(event.currentTarget.value)}
        onBlur={() => setLetters(formatPlateLetters(letters))}
        onKeyDown={(event) => onKeyDown(event, PLATE_DIGITS)}
      />
      {name ? <input type="hidden" name={name} value={compose(digits, letters)} /> : null}
      {suggestions.length > 0 ? (
        <>
          <datalist id={`${listId}-plates`}>{suggestions.map((plate) => <option key={plate} value={plate} />)}</datalist>
          <datalist id={`${listId}-letters`}>{sameNumber.map((plate) => (plate ? <option key={plate.letters} value={formatPlateLetters(plate.letters)} /> : null))}</datalist>
        </>
      ) : null}
    </div>
  );
}
