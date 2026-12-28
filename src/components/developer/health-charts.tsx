import type { ReactNode } from "react";
import type { HealthCheckKey, HealthMeasure } from "@/features/developer/health";

/**
 * The charts of the Developer health card (user request 2026-12-28: charts instead of same-looking text boxes). One
 * picture and one large figure per check; every meter reads the same way, fuller is closer to the limit. Display only:
 * the panel supplies the texts, tones and amounts.
 */
export type HealthTone = "tone-success" | "tone-warning" | "tone-danger" | "tone-neutral";

const ICONS: Partial<Record<HealthCheckKey, ReactNode>> = {
  database: <path d="M13 3 5 14h6l-1 7 8-11h-6l1-7Z" />,
  cpu: <><rect x="6" y="6" width="12" height="12" rx="2" /><rect x="10" y="10" width="4" height="4" /><path d="M9 2.5V6M15 2.5V6M9 18v3.5M15 18v3.5M2.5 9H6M2.5 15H6M18 9h3.5M18 15h3.5" /></>,
  memory: <><rect x="2.5" y="7" width="19" height="9" rx="1.5" /><path d="M7 10v3M12 10v3M17 10v3M6 16v3M10 16v3M14 16v3M18 16v3" /></>,
  disk: <><rect x="3" y="4" width="18" height="7" rx="2" /><rect x="3" y="13" width="18" height="7" rx="2" /><path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6" /></>,
  databaseSize: <><ellipse cx="12" cy="6" rx="7" ry="3" /><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3" /></>,
  storageSize: <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />,
  connections: <><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0V8Z" /><path d="M12 17v4" /></>,
  delayMonitor: <><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2M9.5 2.5h5" /></>,
  fileRetention: <><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="8.5" cy="10" r="1.5" /><path d="m4 17 5-4 3 2.5 3.5-3.5 4.5 4" /></>,
  accountErasure: <><circle cx="10" cy="8" r="4" /><path d="M3 20c0-3.5 3-6 7-6 1.3 0 2.5.3 3.5.7M16 16l5 5M21 16l-5 5" /></>,
  backups: <><path d="M12 3 5 6v5.5c0 4.3 2.9 7.9 7 9.5 4.1-1.6 7-5.2 7-9.5V6l-7-3Z" /><path d="m9 12 2.2 2.2L15.2 10" /></>,
  translation: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.5 3.8 5.6 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.6-3.8-9S9.5 5.5 12 3Z" /></>,
};

/** A picture in the same tile, for something that is not a check. */
export function ToneIcon({ tone, children }: Readonly<{ tone: HealthTone; children: ReactNode }>) {
  return <span className={`icon-tile lg ${tone}`}><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">{children}</svg></span>;
}

export function CheckIcon({ check, tone }: Readonly<{ check: HealthCheckKey; tone: HealthTone }>) {
  return <ToneIcon tone={tone}>{ICONS[check] ?? <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>}</ToneIcon>;
}

/** One amount against its limit; the thin line on the track is where the warning starts. */
export function HealthMeter({ measure, tone, label, valueText }: Readonly<{ measure: HealthMeasure; tone: HealthTone; label: string; valueText: string }>) {
  const share = (amount: number) => `${Math.min(100, Math.max(0, (amount / measure.limit) * 100))}%`;
  return (
    <span className={`developer-gauge ${tone}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={measure.limit} aria-valuenow={Math.min(measure.used, measure.limit)} aria-valuetext={valueText} title={valueText}>
      <i style={{ inlineSize: share(measure.used) }} />
      {measure.warnAt !== null ? <b style={{ insetInlineStart: share(measure.warnAt) }} /> : null}
    </span>
  );
}
