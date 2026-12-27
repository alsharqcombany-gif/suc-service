"use client";

import { useId, useRef, useState, type FormEvent, type InvalidEvent, type ReactNode } from "react";
import { automaticNames } from "@/features/translation/model";
import { locales, type Locale } from "@/i18n/config";

/**
 * Building blocks for dialog forms (user request 2026-12-19: one layout for every dialog form, so a change here
 * reaches every dialog). See design-system `components/modals.md` › "Dialog forms".
 *
 * - `FormSection`: a titled, tinted box whose fields sit in 1–4 equal columns (2 on tablets, 1 on phones).
 * - `LocalizedNameFields`: the four-language name, one row of four.
 * - `InputWithUnit`: a number with its unit (minutes, stars, ×) as an add-on beside it, never over the value.
 * - `useTabbedForm`: a dialog with more than about 10 fields in two or more groups is split into `ModalTabs`;
 *   a required field on a hidden tab opens that tab when the form is submitted.
 */
export function FormSection({ title, hint, icon, columns = 1, id, className, disabled, children }: Readonly<{
  title?: ReactNode;
  /** One short line under the fields of the section. */
  hint?: ReactNode;
  icon?: ReactNode;
  columns?: 1 | 2 | 3 | 4;
  id?: string;
  className?: string;
  disabled?: boolean;
  children: ReactNode;
}>) {
  const hintId = hint && id ? `${id}-hint` : undefined;
  return (
    <fieldset className={["form-section", className ?? ""].filter(Boolean).join(" ")} id={id} disabled={disabled} aria-describedby={hintId}>
      {title ? <legend className="form-section-title">{icon ? <span className="form-section-icon" aria-hidden="true">{icon}</span> : null}{title}</legend> : null}
      <div className="form-section-grid" data-cols={columns}>{children}</div>
      {hint ? <p className="form-section-hint" id={hintId}>{hint}</p> : null}
    </fieldset>
  );
}

const RTL_LOCALES: readonly Locale[] = ["ar", "ur"];

/**
 * The four-language name of a record (task type, fault category…): `name-ar`, `name-en`, `name-hi`, `name-ur`.
 * One language is enough: the empty ones are translated automatically (`fillNames` on the server, 2026-12-27).
 */
export function LocalizedNameFields({ title, labels, copy, values, maxLength, focusLocale, disabled, icon }: Readonly<{
  title: ReactNode;
  /** The label of each language's field. */
  labels: Readonly<Record<Locale, string>>;
  copy: Readonly<{ namesHint: string; namesAutomatic: string }>;
  values?: Partial<Record<Locale, string>> | null;
  maxLength: number;
  /** The language field focused when the dialog opens (the viewer's language). */
  focusLocale?: Locale;
  disabled?: boolean;
  icon?: ReactNode;
}>) {
  const automatic = automaticNames(values);
  const initial = (code: Locale) => (automatic.has(code) ? "" : values?.[code] ?? "");
  const [typed, setTyped] = useState(() => new Set(locales.filter((code) => initial(code) !== "")));
  const hintId = useId();
  return (
    <FormSection title={title} columns={4} disabled={disabled} icon={icon} id={hintId} hint={copy.namesHint}>
      {locales.map((code) => (
        <label key={code} className="field">
          <span className="field-label">{labels[code]}</span>
          <input
            className="input"
            name={`name-${code}`}
            required={typed.size === 0 && code === (focusLocale ?? locales[0])}
            minLength={2}
            maxLength={maxLength}
            lang={code}
            dir={RTL_LOCALES.includes(code) ? "rtl" : "ltr"}
            defaultValue={initial(code)}
            placeholder={copy.namesAutomatic}
            onChange={(event) => {
              const filled = event.currentTarget.value.trim() !== "";
              if (filled !== typed.has(code)) setTyped((shown) => { const next = new Set(shown); if (filled) next.add(code); else next.delete(code); return next; });
            }}
            autoComplete="off"
            autoFocus={code === focusLocale}
          />
        </label>
      ))}
    </FormSection>
  );
}

/** A field control with its unit beside it. Pass the `<input className="input">` as the child. */
export function InputWithUnit({ unit, children }: Readonly<{ unit: ReactNode; children: ReactNode }>) {
  return (
    <span className="input-unit">
      {children}
      <span className="input-unit-label" aria-hidden="true">{unit}</span>
    </span>
  );
}

/**
 * The tab state of a tabbed dialog form. Spread `formProps` on the `<form>`: when the browser reports a required
 * field on a hidden tab, that tab opens first so the message is seen.
 */
export function useTabbedForm<T extends string>(initial: T) {
  const [tab, setTab] = useState<T>(initial);
  const revealing = useRef(false);
  function onInvalidCapture(event: InvalidEvent<HTMLFormElement> | FormEvent<HTMLFormElement>) {
    if (revealing.current) return;
    const field = event.target as HTMLInputElement;
    const panel = field.closest<HTMLElement>("[data-tab]");
    if (!panel?.hidden) return;
    revealing.current = true;
    setTab(panel.dataset.tab as T);
    requestAnimationFrame(() => { revealing.current = false; field.reportValidity(); });
  }
  return { tab, setTab, formProps: { onInvalidCapture } };
}
