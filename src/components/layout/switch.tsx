"use client";

/** The app's on/off switch. `label` names what it switches; the word for its state is beside it, so it is never told by colour alone. */
export function Switch({ checked, label, state, busy, disabled, onChange }: Readonly<{ checked: boolean; label: string; state: string; busy?: boolean; disabled?: boolean; onChange: (next: boolean) => void }>) {
  return (
    <span className={`switch-field${checked ? " is-on" : ""}`}>
      <span aria-hidden="true">{state}</span>
      <button type="button" className="switch" role="switch" aria-checked={checked} aria-label={label} aria-busy={busy || undefined} disabled={disabled || busy} onClick={() => onChange(!checked)}><i aria-hidden="true" /></button>
    </span>
  );
}
