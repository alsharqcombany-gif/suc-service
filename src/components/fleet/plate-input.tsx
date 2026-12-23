"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { fill } from "@/components/fleet/format";
import { formatPlate, formatPlateLetters, parsePlate, PLATE_DIGITS, PLATE_LETTERS_MAX, plateDigits, plateLetters } from "@/features/vehicles/plate";
import type { FleetMessages } from "@/i18n/types";

const SLOTS = Array.from({ length: PLATE_LETTERS_MAX }, (_, index) => index);
/** Position of the number field in `inputs`, after the letter slots. */
const NUMBER = PLATE_LETTERS_MAX;

/**
 * Plate number in every form (user request 2026-12-23): three slots of one letter each, then the four digits in one field.
 * Typing a letter moves to the next slot, Backspace in an empty field to the previous one, and a pasted or suggested
 * whole plate fills everything. `name` sends the composed plate with the form; `onChange` gets it too, "" while incomplete.
 * To clear it, change its `key`. It holds several inputs, so do not wrap it in a `<label>`.
 */
export function PlateInput({ id, name, label, copy, defaultValue = "", suggestions = [], onChange, describedBy, autoFocus }: Readonly<{
  /** Given to the first letter slot, for a `<label htmlFor>`. */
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
  const [letters, setLetters] = useState<string[]>(() => SLOTS.map((index) => initial?.letters[index] ?? ""));
  const [number, setNumber] = useState(initial?.digits ?? "");
  const inputs = useRef<(HTMLInputElement | null)[]>([]);

  const typedLetters = letters.join("");
  // Arabic letters read right to left, Latin ones left to right, whatever the page language.
  const lettersDir = /\p{Script=Latin}/u.test(typedLetters) ? "ltr" : "rtl";

  const compose = (slots: readonly string[], digits: string) => (slots.some(Boolean) && digits.length === PLATE_DIGITS ? formatPlate(digits, slots.join("")) : "");
  const focus = (index: number) => { inputs.current[index]?.focus(); inputs.current[index]?.select(); };

  function update(slots: string[], digits: string) {
    setLetters(slots);
    setNumber(digits);
    onChange?.(compose(slots, digits));
  }

  /** A whole plate pasted or picked from the suggestions, in any field. */
  function fillWhole(value: string): boolean {
    const whole = parsePlate(value);
    if (!whole || whole.digits.length !== PLATE_DIGITS) return false;
    update(SLOTS.map((index) => whole.letters[index] ?? ""), whole.digits);
    focus(NUMBER);
    return true;
  }

  function changeLetter(index: number, value: string) {
    if (fillWhole(value)) return;
    let typed = plateLetters(value);
    // One more letter typed in a filled slot replaces it; several (pasted) fill the slots that follow.
    if (typed.length === 2 && letters[index]) typed = typed.replace(letters[index], "");
    const slots = [...letters];
    if (!typed) {
      if (value !== "") return;
      slots[index] = "";
      return update(slots, number);
    }
    const added = [...typed].slice(0, PLATE_LETTERS_MAX - index);
    added.forEach((letter, offset) => { slots[index + offset] = letter; });
    update(slots, number);
    focus(index + added.length);
  }

  function changeNumber(value: string) {
    // A letter typed after the digits is dropped, it must not replace the letters already entered.
    const stray = typedLetters !== "" && plateLetters(value).length === 1;
    if (!stray && fillWhole(value)) return;
    update(letters, plateDigits(value).slice(0, PLATE_DIGITS));
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>, index: number) {
    if (event.key === "Backspace" && event.currentTarget.value === "" && index > 0) {
      event.preventDefault();
      update(letters.map((letter, slot) => (slot === index - 1 ? "" : letter)), number);
      focus(index - 1);
    } else if (index < NUMBER && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      const next = index + ((event.key === "ArrowLeft") === (lettersDir === "rtl") ? 1 : -1);
      if (next < 0 || next >= NUMBER) return;
      event.preventDefault();
      focus(next);
    }
  }

  // With letters typed, only the plates that start with them are offered.
  const offered = suggestions.filter((plate) => !typedLetters || parsePlate(plate)?.letters.startsWith(typedLetters));

  return (
    <div className="plate-input" role="group" aria-label={label} aria-describedby={describedBy}>
      <div className="plate-letters" dir={lettersDir}>
        {SLOTS.map((index) => (
          <input
            key={index}
            id={index === 0 ? id : undefined}
            ref={(node) => { inputs.current[index] = node; }}
            className="input plate-letter"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            // Plates of one or two letters exist, so only the first is required.
            required={index === 0}
            autoFocus={autoFocus && index === 0}
            aria-label={fill(copy.letter, { n: index + 1 })}
            value={formatPlateLetters(letters[index])}
            onChange={(event) => changeLetter(index, event.currentTarget.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            onFocus={(event) => event.currentTarget.select()}
          />
        ))}
      </div>
      <input
        ref={(node) => { inputs.current[NUMBER] = node; }}
        className="input plate-number"
        inputMode="numeric"
        autoComplete="off"
        required
        pattern={`[0-9]{${PLATE_DIGITS}}`}
        title={copy.digitsHint}
        dir="ltr"
        placeholder={copy.digits}
        aria-label={copy.digits}
        list={offered.length > 0 ? `${listId}-plates` : undefined}
        value={number}
        onChange={(event) => changeNumber(event.currentTarget.value)}
        onKeyDown={(event) => onKeyDown(event, NUMBER)}
      />
      {name ? <input type="hidden" name={name} value={compose(letters, number)} /> : null}
      {offered.length > 0 ? <datalist id={`${listId}-plates`}>{offered.map((plate) => <option key={plate} value={plate} />)}</datalist> : null}
    </div>
  );
}
