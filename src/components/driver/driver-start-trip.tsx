"use client";

import { useCallback, useEffect, useMemo, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal } from "@/components/fleet/modal";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import { startOwnTrip, type MyTripActionResult } from "@/features/trips/actions";
import { DESTINATION_NAME_MAX } from "@/features/trips/model";
import type { LatLng } from "@/features/tracking/geo";
import type { MyTripsData } from "@/features/trips/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { DestinationMap, type DestinationZone } from "./destination-map";

type Source = "task" | "plate";

/** The chosen destination: a geofenced branch/workshop, or a place picked on the map. */
type Destination =
  | Readonly<{ kind: "zone"; zone: DestinationZone }>
  | Readonly<{ kind: "point"; point: LatLng }>;

type FormProps = Readonly<{
  locale: Locale;
  messages: Messages;
  data: MyTripsData;
  initialTaskId?: string | null;
  /** Called after the server accepted the trip; the caller refreshes and confirms. */
  onStarted: () => void;
  onPendingChange?: (pending: boolean) => void;
  /** Extra action beside the submit button (e.g. Cancel in a dialog). */
  secondaryAction?: ReactNode;
}>;

const plateKey = (value: string) => value.trim().replace(/\s+/g, " ").toUpperCase();

/**
 * Driver start-trip form (2026-12-10): the vehicle (from a task assigned to
 * the Driver, or a typed plate; an unknown plate is registered in the
 * Driver's branch), the destination (a place picked on the map, or a
 * branch/workshop), and the departure odometer. Used on "My trips" and in the
 * dashboard "Add trip" dialog. The server enforces every rule again.
 */
export function DriverStartTripForm({ locale, messages, data, initialTaskId = null, onStarted, onPendingChange, secondaryAction }: FormProps) {
  const copy = messages.driver.trips;
  const fleet = messages.fleet.trips;
  const access = useFieldAccess();
  const format = formatters(locale);
  const assignments = data.start.assignments;
  const presetTask = assignments.some((task) => task.taskId === initialTaskId) ? initialTaskId : null;
  const [source, setSource] = useState<Source>(presetTask ? "task" : "plate");
  const [taskId, setTaskId] = useState(presetTask ?? "");
  const [plate, setPlate] = useState("");
  const [destination, setDestination] = useState<Destination | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => { onPendingChange?.(pending); }, [pending, onPendingChange]);

  const zones = data.start.destinations;
  const knownVehicles = useMemo(() => new Map(data.start.vehicles.map((vehicle) => [plateKey(vehicle.plate), vehicle.id])), [data.start.vehicles]);
  const fixLat = access?.fix?.lat;
  const fixLng = access?.fix?.lng;
  const start = useMemo(() => (fixLat !== undefined && fixLng !== undefined ? { lat: fixLat, lng: fixLng } : null), [fixLat, fixLng]);
  const target = useMemo(() => (destination ? (destination.kind === "zone" ? { lat: destination.zone.lat, lng: destination.zone.lng } : destination.point) : null), [destination]);
  const pickPoint = useCallback((point: LatLng) => { setDestination({ kind: "point", point }); setError(null); }, []);
  const pickZone = useCallback((zone: DestinationZone) => { setDestination({ kind: "zone", zone }); setError(null); }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fix = access?.fix;
    if (!fix) return setError(copy.needLocation);
    if (!destination) return setError(copy.needDestination);
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form).entries());
    const chosen = destination.kind === "zone"
      ? { type: destination.zone.type, id: destination.zone.id }
      : { type: "point", lat: destination.point.lat, lng: destination.point.lng, name: String(values.destinationName ?? "") };
    startTransition(async () => {
      const result = await startOwnTrip({
        destination: chosen,
        origin: { lat: fix.lat, lng: fix.lng },
        plate: source === "plate" ? plate : "",
        taskId: source === "task" ? taskId : "",
        odometer: values.odometer ?? "",
      }).catch((): MyTripActionResult => ({ ok: false, error: "failed" }));
      if (!result.ok) return setError(fill(fleet.errors[result.error], { km: format.number(result.lastOdometerKm ?? 0) }));
      setError(null);
      setTaskId("");
      setPlate("");
      setDestination(null);
      form.reset();
      access?.setTripActive(true);
      onStarted();
    });
  }

  const typedKey = plateKey(plate);
  const typedVehicle = typedKey.length >= 2 ? knownVehicles.get(typedKey) : undefined;
  const chosenVehicle = source === "task" ? assignments.find((task) => task.taskId === taskId)?.vehicleId : typedVehicle;
  const lastReading = chosenVehicle ? data.start.lastOdometerKm[chosenVehicle] : undefined;
  const branches = zones.filter((zone) => zone.type === "branch");
  const centers = zones.filter((zone) => zone.type === "center");
  const zoneValue = destination?.kind === "zone" ? `${destination.zone.type}:${destination.zone.id}` : destination?.kind === "point" ? "point" : "";

  return (
    <form className="fleet-form fleet-panel-note" onSubmit={submit} aria-busy={pending || undefined}>
      <fieldset className="fleet-fieldset" disabled={pending}>
        {assignments.length > 0 ? (
          <div className="field">
            <span className="field-label" id="driver-source-label">{copy.source} <span className="required">*</span></span>
            <div className="work-condition-item" role="radiogroup" aria-labelledby="driver-source-label">
              <label><input type="radio" name="source" value="plate" checked={source === "plate"} onChange={() => setSource("plate")} /> {copy.enterPlate}</label>
              <label><input type="radio" name="source" value="task" checked={source === "task"} onChange={() => setSource("task")} /> {copy.fromTask}</label>
            </div>
          </div>
        ) : null}
        {source === "task" ? (
          <label className="field">
            <span className="field-label">{copy.chooseTask} <span className="required">*</span></span>
            <select className="select" required value={taskId} onChange={(event) => setTaskId(event.currentTarget.value)}>
              <option value="" disabled>{copy.chooseTask}</option>
              {assignments.map((task) => (
                <option key={task.taskId} value={task.taskId}>
                  {[task.plate ?? copy.noVehicle, task.cardNumber !== null ? `MC-${task.cardNumber}` : null, task.description.slice(0, 60)].filter(Boolean).join(" · ")}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="field">
            <span className="field-label">{copy.plate} <span className="required">*</span></span>
            <input className="input" name="plate" required minLength={2} maxLength={20} autoComplete="off" list="driver-plate-options"
              placeholder={copy.platePlaceholder} value={plate} onChange={(event) => setPlate(event.currentTarget.value)} aria-describedby="driver-plate-hint" />
            <datalist id="driver-plate-options">
              {data.start.vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.plate}>{vehicle.description ?? undefined}</option>)}
            </datalist>
            <small className="field-hint" id="driver-plate-hint">
              {!data.branchSet ? copy.noBranch : typedKey.length >= 2 && !typedVehicle ? copy.plateNew : copy.plateHint}
            </small>
          </label>
        )}
        <div className="field">
          <span className="field-label" id="driver-destination-label">{copy.destination} <span className="required">*</span></span>
          <DestinationMap label={copy.destinationMap} attribution={messages.gpsTracking.mapAttribution} zones={zones} start={start} destination={target}
            onPickPoint={pickPoint} onPickZone={pickZone} />
          <small className="field-hint">{copy.destinationHint}</small>
          <select className="select" aria-labelledby="driver-destination-label" value={zoneValue}
            onChange={(event) => {
              const [type, id] = event.currentTarget.value.split(":");
              const zone = zones.find((candidate) => candidate.type === type && candidate.id === id);
              if (zone) pickZone(zone);
            }}>
            <option value="" disabled>{copy.chooseDestination}</option>
            {destination?.kind === "point" ? <option value="point" disabled>{copy.pickedPoint}</option> : null}
            {branches.length ? <optgroup label={copy.branchGroup}>{branches.map((zone) => <option key={zone.id} value={`branch:${zone.id}`}>{zone.name}</option>)}</optgroup> : null}
            {centers.length ? <optgroup label={copy.centerGroup}>{centers.map((zone) => <option key={zone.id} value={`center:${zone.id}`}>{zone.name}</option>)}</optgroup> : null}
          </select>
        </div>
        {destination?.kind === "point" ? (
          <label className="field">
            <span className="field-label">{copy.destinationName} <span className="required">*</span></span>
            <input className="input" name="destinationName" required maxLength={DESTINATION_NAME_MAX} autoComplete="off" placeholder={copy.destinationNamePlaceholder} />
          </label>
        ) : null}
        <label className="field">
          <span className="field-label">{copy.odometerStart} <span className="required">*</span></span>
          <input className="input" name="odometer" inputMode="numeric" maxLength={7} required autoComplete="off" aria-describedby="driver-odometer-hint" />
          <small className="field-hint" id="driver-odometer-hint">
            {lastReading !== undefined ? fill(copy.lastOdometer, { km: format.number(lastReading) }) : copy.odometerHint}
          </small>
        </label>
        {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        {!access?.fix ? <small className="field-hint driver-trip-locating" role="status">{copy.locating}</small> : null}
        <div className="form-actions driver-trip-actions">
          <button type="submit" className="btn primary" disabled={pending || !access?.fix} aria-busy={pending || undefined}>
            {pending ? copy.starting : copy.start}
          </button>
          {secondaryAction}
        </div>
      </fieldset>
    </form>
  );
}

/**
 * Dashboard "Add trip" (2026-12-10): opens the start-trip form in a dialog on
 * the dashboard itself. Disabled while a trip is ongoing (one trip at a time)
 * or when the trip options could not be loaded.
 */
export function DriverAddTripButton({ locale, messages, data, onStarted }: Readonly<{
  locale: Locale;
  messages: Messages;
  data: MyTripsData | null;
  onStarted: () => void;
}>) {
  const copy = messages.driver.trips;
  const label = messages.driver.dashboard.addTrip;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ongoing = data?.activeTripId != null;
  const unavailable = data === null || ongoing;
  const reason = data === null ? messages.fleet.common.loadError : ongoing ? messages.driver.dashboard.metrics.ongoingNote : undefined;

  return (
    <>
      <button type="button" className="btn primary" onClick={() => setOpen(true)} disabled={unavailable} title={reason}>
        ＋ {label}
      </button>
      {data ? (
        <FleetModal open={open} onClose={() => { if (!busy) setOpen(false); }} titleId="driver-add-trip-title" title={copy.startTitle}
          description={copy.startDescription} closeLabel={copy.cancel} busy={busy} className="driver-trip-modal">
          {open ? (
            <DriverStartTripForm locale={locale} messages={messages} data={data} onPendingChange={setBusy}
              onStarted={() => { setOpen(false); onStarted(); }}
              secondaryAction={<button className="btn secondary" type="button" onClick={() => setOpen(false)} disabled={busy}>{copy.cancel}</button>} />
          ) : null}
        </FleetModal>
      ) : null}
    </>
  );
}
