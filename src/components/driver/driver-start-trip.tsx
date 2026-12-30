"use client";

import { useCallback, useEffect, useMemo, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { MapPicture } from "@/components/fleet/tile-icons";
import { OdometerPicture, purposePicture, WorkshopPicture } from "@/components/fleet/trip-pictures";
import { ActionTile, AddCarTile, StepRow, Tile, TileRow } from "@/components/worker/start-task-steps";
import { DescriptionComposer } from "@/components/worker/voice-recorder";
import { CarPicture, CloseIcon } from "@/components/worker/task-icons";
import { CancelIcon, CheckIcon, LocationIcon, PlayIcon, PlusIcon, RouteIcon } from "@/components/fleet/modal-icons";
import { PlateInput } from "@/components/fleet/plate-input";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import { DESTINATION_NAME_MAX, parseOdometer, OFFERED_TRIP_PURPOSES, PURPOSE_NOTE_MAX, type OfferedTripPurpose } from "@/features/trips/model";
import { plateKey } from "@/features/vehicles/plate";
import { VOICE_MAX_BYTES } from "@/features/work/model";
import type { LatLng } from "@/features/tracking/geo";
import { findRoad, ROAD_PAUSE_MS } from "@/features/tracking/road";
import { refusalFor } from "@/features/device-access/browser";
import type { Refusal } from "@/features/device-access/model";
import { PermissionHelp } from "@/components/media/permission-help";
import type { MyTripsData } from "@/features/trips/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { DestinationMap, type DestinationZone } from "./destination-map";
import { PlaceSearch } from "./place-search";
import { useViewOnly } from "@/components/layout/view-only";
import { refreshNavBadges } from "@/components/layout/nav-badges";
import { useContentText } from "@/components/i18n/content-text";
import { FormDraft } from "@/components/offline/form-draft";
import { useStartTrip } from "@/components/offline/use-local";

type Source = "task" | "plate";

/** The chosen destination: a geofenced branch/workshop, or a place picked on the map. */
type Destination =
  | Readonly<{ kind: "zone"; zone: DestinationZone }>
  | Readonly<{ kind: "point"; point: LatLng; /** Found with the place, or what was written over the map; null for a point pressed with nothing written. */ name?: string | null }>;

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
 * Each choice is pressed on its picture (user request 2026-12-30): the assigned tasks and the branch's vehicles are in one line.
 * Laid out like the Worker's "New task" card (user request 2026-12-30): the same size, rows without a drawn heading, and buttons that stay in view.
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
  /** The plate is typed in place, not pressed. */
  const [typed, setTyping] = useState(false);
  /** No vehicle to press: the plate is typed from the start, with nothing to go back to (user request 2026-12-30). */
  const noVehicles = !taskOnly && assignments.length === 0 && data.start.vehicles.length === 0;
  const typing = typed || noVehicles;
  // A new key empties the plate slots after a trip starts.
  const [plateForm, setPlateForm] = useState(0);
  const [destination, setDestination] = useState<Destination | null>(null);
  const [purpose, setPurpose] = useState<OfferedTripPurpose | "">("");
  // "Another reason" is written or recorded, as in the chat (user request 2026-12-30).
  const [voice, setVoice] = useState<Blob | null>(null);
  const [recording, setRecording] = useState(false);
  const [keptVoice, setKeptVoice] = useState<Readonly<{ voice: Blob }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => { onPendingChange?.(pending); }, [pending, onPendingChange]);

  const zones = data.start.destinations;
  const home = zones.find((zone) => zone.type === "branch" && zone.id === data.start.homeBranchId) ?? null;
  const knownVehicles = useMemo(() => new Map(data.start.vehicles.map((vehicle) => [plateKey(vehicle.plate), vehicle.id])), [data.start.vehicles]);
  const plateSuggestions = useMemo(() => data.start.vehicles.map((vehicle) => vehicle.plate), [data.start.vehicles]);
  const fixLat = access?.fix?.lat;
  const fixLng = access?.fix?.lng;
  const start = useMemo(() => (fixLat !== undefined && fixLng !== undefined ? { lat: fixLat, lng: fixLng } : null), [fixLat, fixLng]);
  /** The map is open, with this destination on it. */
  const [picking, setPicking] = useState<Readonly<{ from: Destination | null }> | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (recording) return;
    const missing = (message: string, id: string) => { setError(message); document.getElementById(id)?.focus(); };
    if (purpose === "") return missing(copy.choosePurpose, "trip-purpose");
    if (source === "task" ? taskId === "" : !typing && plate === "") return missing(messages.monitor.work.errors.vehicleRequired, "trip-vehicle");
    if (!destination) return missing(copy.needDestination, "trip-destination");
    const destinationName = destination.kind === "zone" ? destination.zone.name : destination.name?.trim() || copy.pickedPoint;
    const spoken = purpose === "other" ? voice : null;
    if (spoken && spoken.size > VOICE_MAX_BYTES) return setError(fleet.errors.voice);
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
      : { type: "point", lat: destination.point.lat, lng: destination.point.lng, name: destinationName };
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
        destination: destinationName,
      }, spoken).catch(() => ({ ok: false as const, error: "failed" as const, message: undefined, lastOdometerKm: undefined }));
      if (!result.ok) {
        access?.cancelTripStart();
        return setError(result.message ?? fill(fleet.errors[result.error], { km: format.number(result.lastOdometerKm ?? 0) }));
      }
      setError(null);
      setTaskId("");
      setPlate("");
      setTyping(false);
      setPlateForm((current) => current + 1);
      setDestination(null);
      choosePurpose("");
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
  const state = { source, taskId, plate, typing: typed, destination, purpose, voice };
  function restore(kept: typeof state) {
    const known = kept.source === "plate" || assignments.some((task) => task.taskId === kept.taskId);
    // Opened for one task: that one stays.
    if (!presetTask && !taskOnly && known) {
      setSource(kept.source);
      setTaskId(kept.taskId);
      setPlate(kept.plate);
      setTyping(kept.source === "plate" && (kept.plate === "" ? kept.typing : !data.start.vehicles.some((vehicle) => vehicle.plate === kept.plate)));
      setPlateForm((current) => current + 1);
    }
    setDestination(kept.destination);
    // Kept before the list changed: a reason no longer offered is chosen again.
    choosePurpose(kept.purpose !== "" && OFFERED_TRIP_PURPOSES.includes(kept.purpose) ? kept.purpose : "");
    if (kept.purpose === "other" && kept.voice) setKeptVoice({ voice: kept.voice });
  }
  const clear = () => setError(null);
  /** The box of "another reason" goes with its recording when a different reason is chosen. */
  function choosePurpose(value: OfferedTripPurpose | "") {
    if (value === purpose) return;
    setPurpose(value);
    setVoice(null);
    setKeptVoice(null);
    setRecording(false);
  }
  const chooseTask = (id: string) => { setSource("task"); setTaskId(id); setPlate(""); setTyping(false); clear(); };
  const choosePlate = (value: string) => { setSource("plate"); setTaskId(""); setPlate(value); setTyping(false); clear(); };
  const typePlate = () => { setSource("plate"); setTaskId(""); setPlate(""); setPlateForm((current) => current + 1); setTyping(true); clear(); };

  const offered = taskOnly ? [] : data.start.vehicles;
  const vehicleTiles = [
    ...(taskOnly ? [] : [<AddCarTile key="add" name={messages.monitor.work.newVehicle.add} onPress={typePlate} />]),
    ...assignments.map((task) => (
      <Tile key={task.taskId} picture={<CarPicture />} name={task.plate ?? copy.noVehicle} note={[task.cardNumber !== null ? `MC-${task.cardNumber}` : null, tx(task.description).slice(0, 40)].filter(Boolean).join(" · ")}
        chosen={source === "task" && taskId === task.taskId} onPress={() => chooseTask(task.taskId)} />
    )),
    ...offered.map((vehicle) => (
      <Tile key={vehicle.id} picture={<CarPicture />} name={vehicle.plate} chosen={source === "plate" && !typing && plate === vehicle.plate} onPress={() => choosePlate(vehicle.plate)} />
    )),
  ];
  const before = taskOnly ? 0 : 1;
  const taskAt = source === "task" ? assignments.findIndex((task) => task.taskId === taskId) : -1;
  const plateAt = source === "plate" && !typing ? offered.findIndex((vehicle) => vehicle.plate === plate) : -1;
  const vehicleAt = taskAt >= 0 ? before + taskAt : plateAt >= 0 ? before + assignments.length + plateAt : -1;

  // The branches are not offered as destinations (user decision 2026-12-30); one pressed or written on the map still counts as itself.
  const places = zones.filter((zone) => zone.type === "center");
  const isPlace = (zone: DestinationZone) => destination?.kind === "zone" && destination.zone.type === zone.type && destination.zone.id === zone.id;
  const placeAt = places.findIndex(isPlace);

  return (
    <form className="fleet-form task-form" onSubmit={(event) => void submit(event)} aria-busy={pending || access?.locating || undefined}>
      <fieldset className="fleet-fieldset" disabled={pending || access?.locating}>
        <div className="task-scroll">
          <div className="task-rows">
            <FormDraft name="trip.start" state={state} restore={restore} />
            {/* Trip reason (required for Driver trips, user decision 2026-12-12), before the vehicle (user request 2026-12-30). */}
            <StepRow id="trip-purpose" title={copy.purpose} required>
              <TileRow id="trip-purpose" label={copy.purpose} messages={messages} chosenAt={purpose === "" ? -1 : OFFERED_TRIP_PURPOSES.indexOf(purpose)}
                tiles={OFFERED_TRIP_PURPOSES.map((value) => (
                  <Tile key={value} picture={purposePicture(value)} name={copy.purposes[value]} chosen={value === purpose} onPress={() => { choosePurpose(value); clear(); }} />
                ))} />
            </StepRow>
            {purpose === "other" ? (
              <StepRow id="trip-reason" title={copy.purposeNote} required>
                <DescriptionComposer messages={messages} labelId="task-step-trip-reason-title" name="purposeNote" maxLength={PURPOSE_NOTE_MAX} placeholder={`${copy.purposeNote}\n${copy.purposeNotePlaceholder}`}
                  disabled={pending || access?.locating} onVoiceChange={setVoice} onRecordingChange={setRecording} restored={keptVoice} />
              </StepRow>
            ) : null}

            <StepRow id="trip-vehicle" title={copy.source} required>
              <div className={`task-swap${typing ? " is-new" : ""}`}>
                <TileRow id="trip-vehicle" label={copy.source} messages={messages} chosenAt={vehicleAt} tiles={vehicleTiles} />
                {typing ? (
                  <div className="task-new-vehicle">
                    <PlateInput key={plateForm} id="driver-plate" label={copy.plate} copy={messages.fleet.plateInput} defaultValue={plate} suggestions={plateSuggestions} onChange={(value) => { setPlate(value); setTyping(true); }} describedBy="driver-plate-hint" autoFocus={typed && !plate} />
                    {noVehicles ? null : <button type="button" className="task-new-vehicle-back" onClick={() => choosePlate("")} aria-label={messages.monitor.work.newVehicle.back} title={messages.monitor.work.newVehicle.back}><CloseIcon size={16} /></button>}
                    <small className="field-hint" id="driver-plate-hint">
                      {!data.branchSet ? copy.noBranch : typedKey.length >= 2 && !typedVehicle ? copy.plateNew : copy.plateHint}
                    </small>
                  </div>
                ) : null}
              </div>
            </StepRow>

            {/* Where to and the odometer, side by side on every screen (user request 2026-12-30). */}
            <div className="task-pair">
              {/* The map first, for any place; then the workshops. Each opens the map, which draws the road to it (user request 2026-12-30). */}
              <StepRow id="trip-destination" title={copy.destination} required>
                <TileRow id="trip-destination" label={copy.destination} messages={messages} chosenAt={destination ? placeAt + 1 : -1}
                  tiles={[
                    destination && placeAt < 0
                      ? <Tile key="map" picture={<MapPicture />} name={destination.kind === "zone" ? tx(destination.zone.name) : destination.name?.trim() || copy.pickedPoint} note={copy.changeDestination} chosen onPress={() => setPicking({ from: destination })} />
                      : <ActionTile key="map" icon={<LocationIcon />} name={copy.fromMap} onPress={() => setPicking({ from: destination })} />,
                    ...places.map((zone) => (
                      <Tile key={`${zone.type}:${zone.id}`} picture={<WorkshopPicture internal />} name={tx(zone.name)} chosen={isPlace(zone)} onPress={() => setPicking({ from: { kind: "zone", zone } })} />
                    )),
                  ]} />
              </StepRow>
              {/* What is typed, together in one box as the readings of a task are. */}
              <StepRow id="trip-details" title={copy.odometerStart} required>
                {/* The field first, then the car's own counter beside it, its number marked: what to read and where to write it (user request 2026-12-30). */}
                <div className="task-odometer">
                  <div className="task-odometer-field">
                    <label className="field-label" htmlFor="driver-odometer">{copy.odometerStart} <span className="required">*</span></label>
                    <div className="input-unit">
                      <input id="driver-odometer" className="input" name="odometer" inputMode="numeric" maxLength={7} required autoComplete="off" aria-describedby="driver-odometer-hint" />
                      <span className="input-unit-label">{copy.odometerUnit}</span>
                    </div>
                    <small className="field-hint" id="driver-odometer-hint">
                      {lastReading !== undefined ? fill(copy.lastOdometer, { km: format.number(lastReading) }) : copy.odometerHint}
                    </small>
                  </div>
                  <span className="task-odometer-picture" aria-hidden="true"><OdometerPicture /></span>
                </div>
              </StepRow>
            </div>
          </div>
        </div>

        {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        <ModalActions className="driver-trip-actions">
          {access?.locating ? <small className="field-hint" role="status">{copy.locating}</small> : null}
          <button type="submit" className="btn primary" disabled={pending || recording || access?.locating} aria-busy={pending || access?.locating || undefined}>
            <PlayIcon />{pending ? copy.starting : copy.start}
          </button>
          {secondaryAction}
        </ModalActions>
      </fieldset>
      <DestinationPicker open={picking !== null} locale={locale} messages={messages} zones={zones} home={home} start={start} initial={picking?.from ?? null}
        onClose={() => setPicking(null)}
        onConfirm={(chosen) => { setDestination(chosen); setError(null); setPicking(null); }} />
    </form>
  );
}

type OwnPlace = Readonly<{ status: "locating" | "unavailable" }> | Readonly<{ status: "denied"; refusal: Refusal }> | Readonly<{ status: "found"; point: LatLng }>;

/**
 * Where the driver is, for the road on the map. Read when the map is opened (user request 2026-12-30), a step of starting
 * the trip and never on opening a page; the trip itself still asks for a fresh position and the camera.
 */
function useOwnPlace(known: LatLng | null): Readonly<{ place: OwnPlace; ask: () => void }> {
  const [place, setPlace] = useState<OwnPlace>(() => (known ? { status: "found", point: known } : { status: navigator.geolocation ? "locating" : "unavailable" }));
  const waiting = place.status === "locating";
  useEffect(() => {
    if (!waiting) return;
    let active = true;
    const done = (next: OwnPlace) => { if (active) setPlace(next); };
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => done({ status: "found", point: { lat: coords.latitude, lng: coords.longitude } }),
      (error) => {
        if (error.code !== error.PERMISSION_DENIED) return done({ status: "unavailable" });
        void refusalFor("location").then((refusal) => done({ status: "denied", refusal }));
      },
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 60_000 },
    );
    return () => { active = false; };
  }, [waiting]);
  return { place, ask: () => { if (navigator.geolocation) setPlace({ status: "locating" }); } };
}

/** The road between two points: undefined while it is looked for, null when there is none. */
function useRoad(from: LatLng | null, to: LatLng | null): readonly LatLng[] | null | undefined {
  const [answer, setAnswer] = useState<Readonly<{ from: LatLng; to: LatLng; road: LatLng[] | null }> | null>(null);
  useEffect(() => {
    if (!from || !to) return;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      void findRoad(from, to, stop.signal).then((road) => { if (!stop.signal.aborted) setAnswer({ from, to, road }); });
    }, ROAD_PAUSE_MS);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [from, to]);
  return answer && answer.from === from && answer.to === to ? answer.road : undefined;
}

/** Under the map: why the road is not drawn, and what to do. Nothing when it is. */
function RoadStatus({ messages, place, ask, failed }: Readonly<{ messages: Messages; place: OwnPlace; ask: () => void; failed: boolean }>) {
  const copy = messages.driver.trips;
  const missing = place.status === "denied" || place.status === "unavailable";
  return (
    <>
      <p className="field-hint chat-location-status" role="status">
        {place.status === "locating" ? copy.locating : missing ? copy.roadNeedsLocation : failed ? copy.roadFailed : null}
        {missing ? <button type="button" className="btn secondary compact" onClick={ask}>{copy.roadAskAgain}</button> : null}
      </p>
      {place.status === "denied" ? (
        <details className="permission-details">
          <summary>{messages.permissionHelp.how}</summary>
          <PermissionHelp messages={messages} permission="location" refusal={place.refusal} />
        </details>
      ) : null}
    </>
  );
}

/**
 * The destination map in its own dialog (2026-12-12): tap the map for a place, a branch or a workshop, or write the
 * place over it (user request 2026-12-30, instead of a list of branches); nothing changes until "Confirm".
 */
function DestinationPicker({ open, locale, messages, zones, home, start, initial, onClose, onConfirm }: Readonly<{
  open: boolean;
  locale: Locale;
  messages: Messages;
  zones: readonly DestinationZone[];
  home: LatLng | null;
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
      <DestinationPickerBody locale={locale} messages={messages} zones={zones} home={home} start={start} initial={initial} onClose={onClose} onConfirm={onConfirm} />
    </FleetModal>
  );
}

function DestinationPickerBody({ locale, messages, zones, home, start, initial, onClose, onConfirm }: Readonly<{
  locale: Locale;
  messages: Messages;
  zones: readonly DestinationZone[];
  home: LatLng | null;
  start: LatLng | null;
  initial: Destination | null;
  onClose: () => void;
  onConfirm: (destination: Destination) => void;
}>) {
  const copy = messages.driver.trips;
  const tx = useContentText();
  const [draft, setDraft] = useState<Destination | null>(initial);
  /** What is written in "Write the place": the name of a point pressed on the map (user request 2026-12-30: no field of its own for the name). */
  const [written, setWritten] = useState("");
  const pickPoint = useCallback((point: LatLng, found: string | null = null) => setDraft({ kind: "point", point, name: found?.slice(0, DESTINATION_NAME_MAX) ?? null }), []);
  const pickZone = useCallback((zone: DestinationZone) => setDraft({ kind: "zone", zone }), []);
  const { place, ask } = useOwnPlace(start);
  const from = place.status === "found" ? place.point : null;
  const target = useMemo(() => (draft ? (draft.kind === "zone" ? { lat: draft.zone.lat, lng: draft.zone.lng } : draft.point) : null), [draft]);
  const road = useRoad(from, target);
  /** A branch, a workshop or a place that was found has its own name. */
  const shownName = draft?.kind === "zone" ? tx(draft.zone.name) : draft?.name?.trim() || written;

  return (
      <div className="fleet-form">
        <PlaceSearch locale={locale} messages={messages} zones={zones} near={from ?? home} onPoint={pickPoint} onZone={pickZone} onWritten={(text) => setWritten(text.slice(0, DESTINATION_NAME_MAX))} />
        <DestinationMap label={copy.destinationMap} attribution={messages.gpsTracking.mapAttribution} zones={zones} home={home} start={from} destination={target} destinationName={draft ? shownName || null : null} road={road} fixMapLabel={copy.fixMap}
          onPickPoint={pickPoint} onPickZone={pickZone} />
        <RoadStatus messages={messages} place={place} ask={ask} failed={road === null} />
        <ModalActions>
          <button type="button" className="btn primary" disabled={!draft} onClick={() => { if (draft) onConfirm(draft.kind === "zone" ? draft : { ...draft, name: shownName || null }); }}><CheckIcon />{copy.confirmDestination}</button>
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
          description={copy.startDescription} wide busy={busy} icon={<RouteIcon />} className="task-modal task-start-modal driver-trip-modal">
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
