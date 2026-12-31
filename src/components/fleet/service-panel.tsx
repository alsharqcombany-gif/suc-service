"use client";

import { WaitingHere } from "@/components/offline/waiting-here";
import { isLater, nowOrLater } from "@/features/offline/client/later";
import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "@/components/offline/router";
import { MetaIcons } from "@/components/excellence/task-type-icons";
import { Card } from "@/components/layout/card";
import { useFocusTarget } from "@/components/layout/focus-target";
import { LoadMoreButton, useLoadMore } from "@/components/layout/load-more";
import { RecordGrid, RecordTile } from "@/components/layout/record-tile";
import { useViewOnly } from "@/components/layout/view-only";
import { saveLastService } from "@/features/vehicle-service/actions";
import type { ServiceState, VehicleService } from "@/features/vehicle-service/model";
import type { FaultCategory } from "@/features/maintenance/fault-types";
import type { CardVehicleChoice, CenterOption } from "@/features/maintenance/server";
import type { Locale } from "@/i18n/config";
import type { Messages, VehicleServiceMessages } from "@/i18n/types";
import { CardFormDialog } from "./card-form-dialog";
import { fill, formatters } from "./format";
import { FleetModal, ModalActions } from "./modal";
import { CancelIcon, EditIcon, PlusIcon, SaveIcon, WrenchIcon } from "./modal-icons";
import { useToast } from "./toast";

const TONE: Readonly<Record<ServiceState, string>> = { due: "tone-danger", soon: "tone-warning", unset: "tone-info", unread: "tone-neutral", ok: "tone-success" };
const PAGE = 6;

/** Where a vehicle stands, in one sentence. */
export function serviceText(service: Pick<VehicleService, "state" | "leftKm">, copy: VehicleServiceMessages, number: (value: number) => string): string {
  if (service.state === "unset") return copy.unset;
  if (service.leftKm === null) return copy.unread;
  if (service.leftKm === 0) return copy.dueNow;
  return fill(service.leftKm > 0 ? copy.left : copy.over, { km: number(Math.abs(service.leftKm)) });
}

/**
 * «الصيانة الدورية» on the Maintenance Supervisor's maintenance cards page (user request 2026-12-29): how far each
 * vehicle is from its next periodic service, those that need it first. A due vehicle opens a periodic card already
 * filled in; closing that card starts the count again. The odometer at the last service is entered by hand once.
 * A reminder opens its vehicle here (`?service=`).
 */
export function ServicePanel({ locale, messages, services, vehicles, centers, faultTypes }: Readonly<{
  locale: Locale;
  messages: Messages;
  /** null: could not be loaded. */
  services: readonly VehicleService[] | null;
  vehicles: readonly CardVehicleChoice[];
  centers: readonly CenterOption[];
  faultTypes: readonly FaultCategory[];
}>) {
  const copy = messages.vehicleService;
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const viewOnly = useViewOnly();
  const list = services ?? [];
  const focusId = useFocusTarget("service", services);
  const page = useLoadMore(list, PAGE, null, focusId ? list.findIndex((service) => service.vehicleId === focusId) : -1);
  const [editing, setEditing] = useState<VehicleService | null>(null);
  const [creating, setCreating] = useState<VehicleService | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const inHand = new Set(vehicles.filter((vehicle) => vehicle.hasOpenCard).map((vehicle) => vehicle.id));

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const km = new FormData(event.currentTarget).get("lastKm");
    setError(null);
    startTransition(async () => {
      const result = await nowOrLater({ action: "service.last", args: [editing.vehicleId, km], entityId: editing.vehicleId, label: editing.plate }, () => saveLastService(editing.vehicleId, km)).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(copy.errors[result.error]);
      setEditing(null);
      if (isLater(result)) return;
      toast.show(copy.form.saved);
      router.refresh();
    });
  }

  return (
    <>
      <Card as="section" kind="list" span className="vehicle-services" titleId="vehicle-services-title" title={copy.title} description={copy.description}
        lead={<span className="icon-tile lg" aria-hidden="true"><WrenchIcon /></span>}>
        {services === null ? <p className="notice tone-warning" role="status">{copy.loadError}</p> : (
          <div id="vehicle-services-list">
            <WaitingHere actions={["service.last"]} />
            <RecordGrid label={copy.title}>
              {page.visible.map((service) => (
                <RecordTile
                  key={service.vehicleId}
                  focus={{ key: `service:${service.vehicleId}`, active: service.vehicleId === focusId }}
                  icon={<WrenchIcon />}
                  title={service.plate}
                  badges={<span className={`status sm no-dot ${TONE[service.state]}`}>{copy.states[service.state]}</span>}
                  meta={[
                    { key: "left", icon: MetaIcons.time, text: <strong>{serviceText(service, copy, format.number)}</strong> },
                    ...(service.currentKm !== null || service.lastKm !== null ? [{ key: "km", icon: MetaIcons.method, text: [
                      service.currentKm !== null ? fill(copy.current, { km: format.number(service.currentKm) }) : null,
                      service.lastKm !== null ? fill(copy.last, { km: format.number(service.lastKm) }) : null,
                    ].filter(Boolean).join(" · ") }] : []),
                    ...(inHand.has(service.vehicleId) ? [{ key: "card", icon: <WrenchIcon />, text: copy.inHand }] : []),
                  ]}
                  actions={viewOnly ? undefined : <>
                    {(service.state === "due" || service.state === "soon") && !inHand.has(service.vehicleId)
                      ? <button className="btn sm primary" type="button" onClick={() => setCreating(service)}><PlusIcon />{copy.openCard}</button> : null}
                    <button className={`btn sm ${service.state === "unset" ? "primary" : "secondary"}`} type="button" onClick={() => { setError(null); setEditing(service); }}><EditIcon />{service.lastKm === null ? copy.record : copy.edit}</button>
                  </>}
                />
              ))}
            </RecordGrid>
            {page.hasMore ? <LoadMoreButton messages={messages} onClick={page.more} shown={format.number(page.visible.length)} total={format.number(list.length)} controls="vehicle-services-list" /> : null}
          </div>
        )}
      </Card>

      <FleetModal open={editing !== null} onClose={() => { if (!pending) setEditing(null); }} titleId="vehicle-service-title" title={fill(copy.form.title, { plate: editing?.plate ?? "" })} description={copy.form.description} busy={pending} icon={<WrenchIcon />}>
        {editing ? (
          <form className="fleet-form" onSubmit={save} aria-busy={pending || undefined}>
            <fieldset className="fleet-fieldset" disabled={pending}>
              <label className="field">
                <span className="field-label">{copy.form.km} <span className="required">*</span></span>
                <input className="input" name="lastKm" inputMode="numeric" autoComplete="off" required maxLength={9} dir="ltr" defaultValue={editing.lastKm ?? ""} aria-describedby={editing.currentKm !== null ? "vehicle-service-now" : undefined} />
                {editing.currentKm !== null ? <small className="field-hint" id="vehicle-service-now">{fill(copy.current, { km: format.number(editing.currentKm) })}</small> : null}
              </label>
              {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
              <ModalActions>
                <button className="btn primary" type="submit" aria-busy={pending || undefined}><SaveIcon />{pending ? copy.form.saving : copy.form.save}</button>
                <button className="btn secondary" type="button" onClick={() => setEditing(null)}><CancelIcon />{copy.form.cancel}</button>
              </ModalActions>
            </fieldset>
          </form>
        ) : null}
      </FleetModal>

      {creating ? (
        <CardFormDialog
          key={creating.vehicleId}
          open
          onClose={() => setCreating(null)}
          onSaved={(message) => { setCreating(null); toast.show(message); router.refresh(); }}
          copy={messages.fleet}
          messages={messages}
          vehicles={vehicles}
          centers={centers}
          faultTypes={faultTypes}
          locale={locale}
          prefill={{ plate: creating.plate, description: copy.cardDescription, faultType: "periodic" }}
        />
      ) : null}
      {toast.node}
    </>
  );
}
