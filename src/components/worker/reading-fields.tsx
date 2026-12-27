"use client";

import { fill } from "@/components/fleet/format";
import { FormSection } from "@/components/fleet/form-layout";
import { useContentText } from "@/components/i18n/content-text";
import { FUEL_LEVELS, isFuelLevel, ODOMETER_MAX, READING_NUMBER_MAX, type AskedReading, type PhotoPhase, type ReadingValues } from "@/features/work/model";
import type { Messages } from "@/i18n/types";

/** The vehicle readings the task's type asks for on one side (2026-12-27), as `reading-…` fields; nothing when none. */
export function ReadingFields({ messages, phase, asked, before }: Readonly<{ messages: Messages; phase: PhotoPhase; asked: readonly AskedReading[]; /** Those given at the start, shown beside the "after" ones. */ before?: ReadingValues }>) {
  const tx = useContentText();
  const { readings, inspection } = messages.monitor.work;
  if (asked.length === 0) return null;
  return (
    <FormSection title={phase === "before" ? readings.titleBefore : readings.titleAfter} columns={Math.min(asked.length, 3) as 1 | 2 | 3}>
      {asked.map(({ key, kind, name }) => {
        const earlier = before?.[key];
        const hintId = earlier === undefined ? undefined : `reading-${key}-before`;
        const odometer = kind === "odometer";
        return (
          <label key={key} className="field">
            <span className="field-label">{name === null ? readings.names[key as keyof typeof readings.names] : tx(name)} <span className="required">*</span></span>
            {kind === "level" ? (
              <select className="select" name={`reading-${key}`} required defaultValue="" aria-describedby={hintId}>
                <option value="" disabled>{messages.fleet.detail.choose}</option>
                {FUEL_LEVELS.map((level) => <option key={level} value={level}>{inspection.fuelLevels[level]}</option>)}
              </select>
            ) : (
              <input className="input" name={`reading-${key}`} type="number" inputMode={odometer ? "numeric" : "decimal"} min={odometer && typeof earlier === "number" ? earlier : 0} max={odometer ? ODOMETER_MAX : READING_NUMBER_MAX} step={odometer ? 1 : 0.01} required aria-describedby={hintId} />
            )}
            {earlier === undefined ? null : <small className="field-hint" id={hintId}>{fill(readings.earlier, { value: isFuelLevel(earlier) ? inspection.fuelLevels[earlier] : earlier })}</small>}
          </label>
        );
      })}
    </FormSection>
  );
}
