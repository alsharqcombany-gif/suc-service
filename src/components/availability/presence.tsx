import { fill, formatters } from "@/components/fleet/format";
import type { Availability } from "@/features/availability/model";
import type { Locale } from "@/i18n/config";
import type { ReactNode } from "react";
import type { Messages } from "@/i18n/types";

/**
 * A Worker's or Driver's own status, shown only on their profile (user request 2026-12-22) as a
 * messaging-app style dot on the picture and one line under the name. Both statuses stay automatic:
 * online (green) = on shift and free; busy (amber) = on shift with a task or trip; offline (grey) = off shift.
 */
type Presence = "online" | "busy" | "offline";

function presenceOf(status: Availability): Presence {
  if (!status.working) return "offline";
  return status.available ? "online" : "busy";
}

function presenceText(locale: Locale, messages: Messages, status: Availability) {
  const copy = messages.operations.availability;
  const label = status.working ? `${status.available ? copy.available : copy.busy} · ${copy.working}` : copy.notWorking;
  const detail = status.working
    ? (status.available ? copy.availableHint : copy.busyHint)
    : status.nextShiftAt ? fill(copy.nextShift, { time: formatters(locale).dateTime(status.nextShiftAt) }) : copy.noShiftPicked;
  return { label, detail };
}

/** Wraps the avatar and pins the dot to its corner. */
export function PresenceAvatar({ locale, messages, status, children }: Readonly<{ locale: Locale; messages: Messages; status: Availability; children: ReactNode }>) {
  const { label } = presenceText(locale, messages, status);
  return (
    <span className="presence-avatar">
      {children}
      <span className={`presence-dot is-${presenceOf(status)}`} role="img" aria-label={label} title={label} />
    </span>
  );
}

/** The line under the name: a small dot, the status, and the hint or next shift. */
export function PresenceLine({ locale, messages, status }: Readonly<{ locale: Locale; messages: Messages; status: Availability }>) {
  const { label, detail } = presenceText(locale, messages, status);
  return (
    <p className="presence-line">
      <span className={`presence-dot sm is-${presenceOf(status)}`} aria-hidden="true" />
      <strong>{label}</strong>
      <small>{detail}</small>
    </p>
  );
}
