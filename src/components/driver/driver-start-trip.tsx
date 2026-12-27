"use client";

import { useCallback, useEffect, useMemo, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, CheckIcon, LocationIcon, PlayIcon, PlusIcon, RouteIcon } from "@/components/fleet/modal-icons";
import { PlateInput } from "@/components/fleet/plate-input";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import { DESTINATION_NAME_MAX, parseOdometer, PURPOSE_NOTE_MAX, TRIP_PURPOSES, type TripPurpose } from "@/features/trips/model";
import { plateKey } from "@/features/vehicles/plate";
import type { LatLng } from "@/features/tracking/geo";
import type { MyTripsData } from "@/features/trips/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { DestinationMap, type DestinationZone } from "./destination-map";
import { useViewOnly } from "@/components/layout/view-only";
import { refreshNavBadges } from "@/components/layout/nav-badges";
import { useContentText } from "@/components/i18n/content-text";
import { FormDraft } from "@/components/offline/form-draft";
import { useStartTrip } from "@/components/offline/use-local";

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
  /** Only the given task's trip may start (its Driver has no other choice during an active task). */
  taskOnly?: boolean;
  /** Called after the server accepted the trip; the caller refreshes and confirms. */
  onStarted: (/** On this device only, for now. */ saved: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
  /** Extra action beside the submit button (e.g. Cancel in a dialog). */
  secondaryAction?: ReactNode;
}>;

/**
 * Driver start-trip form (2026-12-10): the vehicle (from a task assigned to
 * the Driver, or a typed plate; an unknown plate is registered in the
 * Driver's branch), the destination (a place picked on the map, or a
 * branch/workshop), and the departure odometer. Used on "My trips" and in the
 * dashboard "Add trip" dialog. The server enforces every rule again.
 */
export function DriverStartTripForm({ locale, messages, data, initialTaskId = null, taskOnly = false, onStarted, onPendingChange, secondaryAction }: FormProps) {
  const tx = useContentText();
  const copy = messages.driver.trips;
  const fleet = messages.fleet.trips;
  const access = useFieldAccess();
  const startTrip = useStartTrip();
  const format = formatters(locale);
  // Only tasks whose trip may start now: one waiting for the shift or its start time would be refused.
  const assignments = data.start.assignments.filter((task) => task.canStart);
  const presetTask = assignments.some((task) => task.taskId === initialTaskId) ? initialTaskId : null;
  const [source, setSource] = useState<Source>(presetTask ? "task" : "plate");
  const [taskId, setTaskId] = useState(presetTask ?? "");
  const [plate, setPlate] = useState("");
  // A new key empties the plate slots after a trip starts.
  const [plateForm, setPlateForm] = useState(0);
  const [destination, setDestination] = useState<Destination | null>(null);
  const [purpose, setPurpose] = useState<TripPurpose | "">("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => { onPendingChange?.(pending); }, [pending, onPendingChange]);

  const zones = data.start.destinations;
  const knownVehicles = useMemo(() => new Map(data.start.vehicles.map((vehicle) => [plateKey(vehicle.plate), vehicle.id])), [data.start.vehicles]);
  const plateSuggestions = useMemo(() => data.start.vehicles.map((vehicle) => vehicle.plate), [data.start.vehicles]);
  const fixLat = access?.fix?.lat;
  const fixLng = access?.fix?.lng;
  const start = useMemo(() => (fixLat !== undefined && fixLng !== undefined ? { lat: fixLat, lng: fixLng } : null), [fixLat, fixLng]);
  const [picking, setPicking] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!destination) return setError(copy.needDestination);
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form).entries());
    // Said now and not when it is sent: without a connection the driver would only learn it later.
    const reading = parseOdometer(values.odometer);
    if (lastReading !== undefined && typeof reading === "number" && reading < lastReading) return setError(fill(fleet.errors.odometerBelowLast, { km: format.number(lastReading) }));
    // Location (and Camera) are asked for only now, when the trip is started (user decision 2026-12-22).
    setError(null);
    const ready = await access?.prepareTrip();
    if (!ready?.ok) return setError(ready?.message ?? copy.needLocation);
    const fix = ready.fix;
    const chosen = destination.kind === "zone"
      ? { type: destination.zone.type, id: destination.zone.id }
      : { type: "point", lat: destination.point.lat, lng: destination.point.lng, name: String(values.destinationName ?? "") };
    startTransition(async () => {
      const task = source === "task" ? assignments.find((item) => item.taskId === taskId) : undefined;
      const result = await startTrip({
        destination: chosen,
        origin: { lat: fix.lat, lng: fix.lng },
        plate: source === "plate" ? plate : "",
        taskId: source === "task" ? taskId : "",
        odometer: values.odometer ?? "",
        purpose,
        purposeNote: purpose === "other" ? String(values.purposeNote ?? "") : "",
      }, {
        plate: task ? task.plate : plate || null, vehicleId: chosenVehicle ?? null, cardNumber: task?.cardNumber ?? null,
        destination: destination.kind === "zone" ? destination.zone.name : String(values.destinationName ?? ""),
      }).catch(() => ({ ok: false as const, error: "failed" as const, message: undefined, lastOdometerKm: undefined }));
      if (!result.ok) {
        access?.cancelTripStart();
        return setError(result.message ?? fill(fleet.errors[result.error], { km: format.number(result.lastOdometerKm ?? 0) }));
      }
      setError(null);
      setTaskId("");
      setPlate("");
      setPlateForm((current) => current + 1);
      setDestination(null);
      setPurpose("");
      form.reset();
      access?.setTripActive(true);
      // A trip started for a new assigned task starts the task: the "new tasks" badge goes down.
      if (source === "task" && !result.saved) refreshNavBadges();
      onStarted(result.saved);
    });
  }

  const typedKey = plateKey(plate);
  const typedVehicle = typedKey.length >= 2 ? knownVehicles.get(typedKey) : undefined;
  const chosenVehicle = source === "task" ? assignments.find((task) => task.taskId === taskId)?.vehicleId : typedVehicle;
  const lastReading = chosenVehicle ? data.start.lastOdometerKm[chosenVehicle] : undefined;
  const state = { source, taskId, plate, destination, purpose };
  function restore(kept: typeof state) {
    const known = kept.source === "plate" || assignments.some((task) => task.taskId === kept.taskId);
    // Opened for one task: that one stays.
    if (!presetTask && !taskOnly && known) { setSource(kept.source); setTaskId(kept.taskId); }
    setPlate(kept.plate);
    setPlateForm((current) => current + 1);
    setDestination(kept.destination);
    setPurpose(kept.purpose);
  }
  return (
    <form className="fleet-form fleet-panel-note" onSubmit={(event) => void submit(event)} aria-busy={pending || access?.locating || undefined}>
      <fieldset className="fleet-fieldset" disabled={pending || access?.locating}>
        <FormDraft name="trip.start" state={state} restore={restore} />
        {assignments.length > 0 && !taskOnly ? (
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
                  {[task.plate ?? copy.noVehicle, task.cardNumber !== null ? `MC-${task.cardNumber}` : null, tx(task.description).slice(0, 60)].filter(Boolean).join(" · ")}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <div className="field">
            <label className="field-label" htmlFor="driver-plate">{copy.plate} <span className="required">*</span></label>
            <PlateInput key={plateForm} id="driver-plate" label={copy.plate} copy={messages.fleet.plateInput} defaultValue={plate} suggestions={plateSuggestions} onChange={setPlate} describedBy="driver-plate-hint" />
            <small className="field-hint" id="driver-plate-hint">
              {!data.branchSet ? copy.noBranch : typedKey.length >= 2 && !typedVehicle ? copy.plateNew : copy.plateHint}
            </small>
          </div>
        )}
        {/* Trip reason (required for Driver trips, user decision 2026-12-12). */}
        <label className="field">
          <span className="field-label">{copy.purpose} <span className="required">*</span></span>
          <select className="select" name="purpose" required value={purpose} onChange={(event) => setPurpose(event.currentTarget.value as TripPurpose)}>
            <option value="" disabled>{copy.choosePurpose}</option>
            {TRIP_PURPOSES.map((value) => <option key={value} value={value}>{copy.purposes[value]}</option>)}
          </select>
        </label>
        {purpose === "other" ? (
          <label className="field">
            <span className="field-label">{copy.purposeNote} <span className="required">*</span></span>
            <input className="input" name="purposeNote" required minLength={2} maxLength={PURPOSE_NOTE_MAX} autoComplete="off" placeholder={copy.purposeNotePlaceholder} />
          </label>
        ) : null}
        <div className="field">
          <span className="field-label" id="driver-destination-label">{copy.destination} <span className="required">*</span></span>
          {/* A field that opens the map picker (user request 2026-12-12). */}
          <button type="button" className="input driver-destination-field" aria-labelledby="driver-destination-label" aria-haspopup="dialog"
            aria-describedby="driver-destination-value" onClick={() => setPicking(true)}>
            <LocationIcon />
            <span id="driver-destination-value" className={destination ? undefined : "is-placeholder"}>
              {destination?.kind === "zone" ? tx(destination.zone.name) : destination?.kind === "point" ? copy.pickedPoint : copy.destinationPlaceholder}
            </span>
            {destination ? <span className="driver-destination-change">{copy.changeDestination}</span> : null}
          </button>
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
        {access?.locating ? <small className="field-hint driver-trip-locating" role="status">{copy.locating}</small> : null}
        <ModalActions className="form-actions driver-trip-actions">
          <button type="submit" className="btn primary" disabled={pending || access?.locating} aria-busy={pending || access?.locating || undefined}>
            <PlayIcon />{pending ? copy.starting : copy.start}
          </button>
          {secondaryAction}
        </ModalActions>
      </fieldset>
      <DestinationPicker open={picking} messages={messages} zones={zones} start={start} initial={destination}
        onClose={() => setPicking(false)}
        onConfirm={(chosen) => { setDestination(chosen); setError(null); setPicking(false); }} />
    </form>
  );
}

/**
 * The destination map in its own dialog (2026-12-12): tap the map for a place,
 * or tap / choose a branch or workshop; nothing changes until "Confirm".
 */
function DestinationPicker({ open, messages, zones, start, initial, onClose, onConfirm }: Readonly<{
  open: boolean;
  messages: Messages;
  zones: readonly DestinationZone[];
  start: LatLng | null;
  initial: Destination | null;
  onClose: () => void;
  onConfirm: (destination: Destination) => void;
}>) {
  const copy = messages.driver.trips;
  return (
    <FleetModal open={open} onClose={onClose} titleId="driver-destination-title" title={copy.destinationPickerTitle} description={copy.destinationHint}
      icon={<LocationIcon />} wide className="driver-destination-modal">
      {/* Mounted on each opening, so the draft starts from the destination already chosen. */}
      <DestinationPickerBody messages={messages} zones={zones} start={start} initial={initial} onClose={onClose} onConfirm={onConfirm} />
    </FleetModal>
  );
}

function DestinationPickerBody({ messages, zones, start, initial, onClose, onConfirm }: Readonly<{
  messages: Messages;
  zones: readonly DestinationZone[];
  start: LatLng | null;
  initial: Destination | null;
  onClose: () => void;
  onConfirm: (destination: Destination) => void;
}>) {
  const tx = useContentText();
  const copy = messages.driver.trips;
  const [draft, setDraft] = useState<Destination | null>(initial);
  const pickPoint = useCallback((point: LatLng) => setDraft({ kind: "point", point }), []);
  const pickZone = useCallback((zone: DestinationZone) => setDraft({ kind: "zone", zone }), []);
  const target = useMemo(() => (draft ? (draft.kind === "zone" ? { lat: draft.zone.lat, lng: draft.zone.lng } : draft.point) : null), [draft]);
  const branches = zones.filter((zone) => zone.type === "branch");
  const centers = zones.filter((zone) => zone.type === "center");
  const zoneValue = draft?.kind === "zone" ? `${draft.zone.type}:${draft.zone.id}` : draft?.kind === "point" ? "point" : "";

  return (
      <div className="fleet-form">
        <DestinationMap label={copy.destinationMap} attribution={messages.gpsTracking.mapAttribution} zones={zones} start={start} destination={target}
          onPickPoint={pickPoint} onPickZone={pickZone} />
        <label className="field">
          <span className="field-label">{copy.chooseDestination}</span>
          <select className="select" value={zoneValue}
            onChange={(event) => {
              const [type, id] = event.currentTarget.value.split(":");
              const zone = zones.find((candidate) => candidate.type === type && candidate.id === id);
              if (zone) pickZone(zone);
            }}>
            <option value="" disabled>{copy.chooseDestination}</option>
            {draft?.kind === "point" ? <option value="point" disabled>{copy.pickedPoint}</option> : null}
            {branches.length ? <optgroup label={copy.branchGroup}>{branches.map((zone) => <option key={zone.id} value={`branch:${zone.id}`}>{tx(zone.name)}</option>)}</optgroup> : null}
            {centers.length ? <optgroup label={copy.centerGroup}>{centers.map((zone) => <option key={zone.id} value={`center:${zone.id}`}>{tx(zone.name)}</option>)}</optgroup> : null}
          </select>
        </label>
        <ModalActions>
          <button type="button" className="btn primary" disabled={!draft} onClick={() => { if (draft) onConfirm(draft); }}><CheckIcon />{copy.confirmDestination}</button>
          <button type="button" className="btn secondary" onClick={onClose}><CancelIcon />{copy.cancel}</button>
        </ModalActions>
      </div>
  );
}

/**
 * Dashboard "Add trip" (2026-12-10): opens the start-trip form in a dialog on
 * the dashboard itself. Disabled while a trip is ongoing (one trip at a time)
 * or when the trip options could not be loaded.
 */
export function DriverAddTripButton({ locale, messages, data, onStarted, initialTaskId = null, taskOnly = false, label = messages.driver.dashboard.addTrip }: Readonly<{
  locale: Locale;
  messages: Messages;
  data: MyTripsData | null;
  onStarted: (saved: boolean) => void;
  /** An assigned task to start (from "Start trip" on the dashboard): the dialog opens with it selected. */
  initialTaskId?: string | null;
  /** On the active-task card: the button starts this task's trip only, and the dialog waits for a press. */
  taskOnly?: boolean;
  label?: string;
}>) {
  const copy = messages.driver.trips;
  const [open, setOpen] = useState(() => !taskOnly && initialTaskId !== null && data !== null && data.activeTripId == null);
  const [busy, setBusy] = useState(false);
  const ongoing = data?.activeTripId != null;
  // Viewing another account: no "add trip" (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  const unavailable = data === null || ongoing;
  const reason = data === null ? messages.fleet.common.loadError : ongoing ? messages.driver.dashboard.metrics.ongoingNote : undefined;

  if (viewOnly) return null;
  return (
    <>
      <button type="button" className="btn primary" onClick={() => setOpen(true)} disabled={unavailable} title={reason}>
        <PlusIcon />{label}
      </button>
      {data ? (
        <FleetModal open={open} onClose={() => { if (!busy) setOpen(false); }} titleId="driver-add-trip-title" title={copy.startTitle}
          description={copy.startDescription} busy={busy} icon={<RouteIcon />} className="driver-trip-modal">
          {open ? (
            <DriverStartTripForm locale={locale} messages={messages} data={data} initialTaskId={initialTaskId} taskOnly={taskOnly} onPendingChange={setBusy}
              onStarted={(saved) => { setOpen(false); onStarted(saved); }}
              secondaryAction={<button className="btn secondary" type="button" onClick={() => setOpen(false)} disabled={busy}><CancelIcon />{copy.cancel}</button>} />
          ) : null}
        </FleetModal>
      ) : null}
    </>
  );
}
