"use client";

import { useState } from "react";
import { FormSection } from "@/components/fleet/form-layout";
import { PlusIcon, TrashIcon } from "@/components/fleet/modal-icons";
import { CUSTOM_READING_KINDS, CUSTOM_READINGS_MAX, isHandover, READING_NAME_MAX, READING_TIMINGS, READINGS, type CustomReading, type ReadingRule, type TaskType } from "@/features/work/model";
import type { Messages } from "@/i18n/types";

/** What the fields below say, as the server action takes it. */
export function readingRuleOf(form: FormData): unknown {
  const all = (name: string) => form.getAll(`reading-custom-${name}`);
  const [ids, names, kinds, timings] = [all("id"), all("name"), all("kind"), all("timing")];
  return {
    ...Object.fromEntries(READINGS.map((reading) => [reading, form.get(`reading-${reading}`)])),
    custom: ids.map((id, index) => ({ id, name: names[index], kind: kinds[index], timing: timings[index] })),
  };
}

const newId = () => `custom_${Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;

/**
 * "Required readings" of the task-type form (2026-12-27): when the odometer, the fuel and the oil are read, and any
 * other reading the Admin adds: its name (typed once, translated by itself), a number or a level, and when it is read.
 */
export function ReadingRuleFields({ messages, type, rule, disabled }: Readonly<{ messages: Messages; /** Empty for a new type. */ type: TaskType; rule: ReadingRule | undefined; disabled?: boolean }>) {
  const copy = messages.excellence.cards;
  const [custom, setCustom] = useState<Pick<CustomReading, "id">[]>(() => [...(rule?.custom ?? [])]);
  const [addedId, setAddedId] = useState<string | null>(null);

  function add() {
    const id = newId();
    setAddedId(id);
    setCustom((current) => [...current, { id }]);
  }

  const timings = READING_TIMINGS.map((timing) => <option key={timing} value={timing}>{copy.readingTimings[timing]}</option>);
  return (
    <FormSection title={copy.readings} hint={isHandover(type) ? `${copy.readingsHint} ${copy.readingsHandoverNote}` : copy.readingsHint} columns={3} id="evaluation-readings" disabled={disabled}>
      {READINGS.map((reading) => (
        <label key={reading} className="field">
          <span className="field-label">{copy.readingNames[reading]}</span>
          <select className="select" name={`reading-${reading}`} defaultValue={rule?.[reading] ?? ""}>
            <option value="">{copy.readingNone}</option>
            {timings}
          </select>
        </label>
      ))}
      {custom.map(({ id }) => {
        const saved = rule?.custom?.find((reading) => reading.id === id);
        return (
          <div key={id} className="reading-row span-all">
            <input type="hidden" name="reading-custom-id" value={id} />
            <label className="field">
              <span className="field-label">{copy.customReading.name}</span>
              <input className="input" name="reading-custom-name" required minLength={2} maxLength={READING_NAME_MAX} defaultValue={saved?.name ?? ""} placeholder={copy.customReading.placeholder} dir="auto" autoComplete="off" autoFocus={id === addedId} />
            </label>
            <label className="field">
              <span className="field-label">{copy.customReading.kind}</span>
              <select className="select" name="reading-custom-kind" defaultValue={saved?.kind ?? "number"}>
                {CUSTOM_READING_KINDS.map((kind) => <option key={kind} value={kind}>{copy.customReading.kinds[kind]}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field-label">{copy.customReading.timing}</span>
              <select className="select" name="reading-custom-timing" required defaultValue={saved?.timing ?? ""}>
                <option value="" disabled>{messages.fleet.detail.choose}</option>
                {timings}
              </select>
            </label>
            <button type="button" className="btn sm danger" onClick={() => setCustom((current) => current.filter((reading) => reading.id !== id))}><TrashIcon />{copy.customReading.remove}</button>
          </div>
        );
      })}
      {custom.length < CUSTOM_READINGS_MAX ? <div className="span-all"><button type="button" className="btn sm secondary" onClick={add}><PlusIcon />{copy.customReading.add}</button></div> : null}
    </FormSection>
  );
}
