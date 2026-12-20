import { fill, formatters } from "@/components/fleet/format";
import { Card } from "@/components/layout/card";
import type { Availability } from "@/features/availability/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/**
 * A Worker's or Driver's two statuses (user request 2026-12-20), both automatic: available or busy
 * (from their tasks and trips), and working or not working (from the shift the Admin assigned).
 * `status` null: could not be loaded.
 */
export function ShiftCard({ locale, messages, status }: Readonly<{ locale: Locale; messages: Messages; status: Availability | null }>) {
  const copy = messages.operations.availability;
  const shift = status?.working ? copy.workingHint : status?.nextShiftAt ? fill(copy.notWorkingHint, { time: formatters(locale).dateTime(status.nextShiftAt) }) : copy.noShift;
  return (
    <Card as="article" kind="content" span compact titleId="my-status-title" aria-labelledby="my-status-title" title={copy.title} description={copy.description}>
      {status === null ? <p className="notice tone-warning" role="status">{copy.loadError}</p> : (
        <div className="shift-status">
          <p><span className={`status sm ${status.available ? "tone-success" : "tone-warning"}`}>{status.available ? copy.available : copy.busy}</span> <small>{status.available ? copy.availableHint : copy.busyHint}</small></p>
          <p><span className={`status sm ${status.working ? "tone-success" : "tone-neutral"}`}>{status.working ? copy.working : copy.notWorking}</span> <small>{shift}</small></p>
        </div>
      )}
    </Card>
  );
}
