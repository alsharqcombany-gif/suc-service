"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, CheckIcon, ClipboardIcon, PlusIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { PlateInput } from "@/components/fleet/plate-input";
import { NEW_VEHICLE, readingsAsked, taskTypeName, type TakenTask, type TaskType, type TaskTypeOption, type WorkError } from "@/features/work/model";
import { loadTakenToday } from "@/features/work/actions";
import { plateKey } from "@/features/vehicles/plate";
import { plateRead, vehicleRead } from "@/features/vehicles/plate-reading";
import { readPlate } from "@/features/vehicles/read-plate";
import type { NewOp } from "@/features/offline/client/db";
import type { Locale } from "@/i18n/config";
import type { BranchChoice, ParticipantChoice, VehicleChoice } from "@/features/work/server";
import type { Messages } from "@/i18n/types";
import { PeopleButton } from "./people-button";
import { ReadingFields } from "./reading-fields";
import { PlateStage } from "./task-card-photos";
import { uploadTaskPhoto } from "./task-photos";
import { compressImage } from "@/components/media/compress-image";
import { PeoplePicker, StepRow, TypePicker, VehiclePicker } from "./start-task-steps";
import { CloseIcon, PersonIcon } from "./task-icons";
import { useViewOnly } from "@/components/layout/view-only";
import { useContentText } from "@/components/i18n/content-text";
import { useOffline } from "@/components/offline/offline-provider";
import { FormDraft } from "@/components/offline/form-draft";
import { useCanReopen, useRecord, useRefresh, useTakenPlates } from "@/components/offline/use-local";

/** `taskTypes`: the types the Admin has not hidden (built-in and added ones). */
export type StartTaskChoices = Readonly<{ vehicles: VehicleChoice[] | null; participants: ParticipantChoice[] | null; branches: BranchChoice[] | null; taskTypes: TaskTypeOption[] | null; /** Today's tasks on these vehicles, when the page was read. */ taken: TakenTask[] | null }>;

/**
 * "+ Add new task" (user design, 2027-01-02): press the type's picture, then photograph the vehicle's plate. That photo starts
 * the task by itself, there is no start button: the plate is read on the device and its vehicle found; when it cannot be read, or is
 * not one of the branch's, the person presses the vehicle or checks the plate. The plate's photo is one more than
 * those the type asks for, which are all taken while working, on the same card (`active-report-card.tsx`): it takes this one's
 * place, in the same size and the same spot. The server records the start time. With offline work on, the dialog closes as soon as the task
 * is on the device: the photo is sent behind it, and a refusal opens it again with everything in it. Returns the
 * trigger button and the dialog and toast to render. The description field was removed (user request 2026-12-29); the
 * server still takes one, for tasks kept on a device before that.
 */
export function useStartTaskDialog({ locale, messages, vehicles, participants, branches, taskTypes, taken }: Readonly<{ locale: Locale; messages: Messages } & StartTaskChoices>) {
  const refresh = useRefresh();
  const offline = useOffline();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The type chosen in the form: the header names the card. */
  const [chosenType, setChosenType] = useState<TaskTypeOption | null>(null);
  /** On the device, and closed; the form stays until the server has answered. */
  const [sending, setSending] = useState(false);
  /** Said already when it was kept on the device: without a connection the answer after it must not say something else. */
  const told = useRef(false);
  /** Closed by the person: what was chosen goes with it (user request 2026-12-29). A browser that closes by itself still loses nothing. */
  const closed = useRef(false);
  /** Who works with the person: chosen from the header's button (user request 2027-01-02), and sent with the start. */
  const [people, setPeople] = useState<readonly string[]>([]);
  const [peopleOpen, setPeopleOpen] = useState(false);
  const forget = () => { setChosenType(null); setPeople([]); setPeopleOpen(false); };
  const setShown = (shown: boolean) => { closed.current = !shown; setOpen(shown); if (!shown) forget(); };
  const partners = (participants ?? []).filter((person) => people.includes(person.id));
  // Viewing another account: no "add new task" (QA P4; the server refuses the write anyway).
  const viewOnly = useViewOnly();

  const button = viewOnly ? null : (
    <button type="button" className="btn primary" onClick={() => setShown(true)}><PlusIcon />{messages.monitor.workerDashboard.addTask}</button>
  );

  const node = (
    <>
      <FleetModal
        open={open}
        onClose={() => setShown(false)}
        titleId="worker-start-task-title"
        title={chosenType ? messages.monitor.work.card.current : messages.monitor.work.title}
        aside={participants ? (
          <PeopleButton label={partners.length === 0 ? messages.monitor.work.card.addPeople : new Intl.ListFormat(locale).format(partners.map((person) => person.name))}
            count={partners.length > 0 ? formatters(locale).number(partners.length) : null} disabled={busy} onPress={() => setPeopleOpen(true)} />
        ) : undefined}
        wide
        busy={busy}
        icon={<ClipboardIcon />}
        className="task-modal task-start-modal"
        keep={sending}
      >
        {open || sending ? (
          <StartTaskForm
            locale={locale}
            messages={messages}
            taskTypes={taskTypes}
            vehicles={vehicles}
            participants={participants}
            branches={branches}
            taken={taken}
            chosen={people}
            setChosen={setPeople}
            peopleOpen={peopleOpen}
            setPeopleOpen={setPeopleOpen}
            onBusyChange={setBusy}
            onTypeChange={setChosenType}
            onCancel={() => setShown(false)}
            discarded={() => closed.current}
            onStored={() => {
              told.current = true;
              setSending(true);
              setOpen(false);
              // The card itself says that it started; only what it does not say is said here.
              if (offline && !offline.state.online) toast.show(offline.copy.saved.toast);
            }}
            onRefused={() => {
              told.current = false;
              setSending(false);
              setShown(true);
            }}
            onStarted={(missingBefore) => {
              setSending(false);
              setOpen(false);
              forget();
              if (!told.current) toast.show(missingBefore ? messages.monitor.work.startedMissingBefore : messages.monitor.work.started);
              told.current = false;
              refresh(true);
            }}
          />
        ) : null}
      </FleetModal>
      {toast.node}
    </>
  );

  /** Opens the dialog (a paused task just made room for a higher-priority one). */
  const show = () => { if (!viewOnly) setShown(true); };

  return { button, node, show };
}

const NONE_TAKEN: readonly TakenTask[] = [];

type FormProps = Readonly<{ locale: Locale; messages: Messages; /** Who works with the person. */ chosen: readonly string[]; setChosen: (ids: readonly string[]) => void; peopleOpen: boolean; setPeopleOpen: (open: boolean) => void; onBusyChange: (busy: boolean) => void; onTypeChange: (type: TaskTypeOption | null) => void; onCancel: () => void; /** Whether the person closed the form themselves. */ discarded: () => boolean; /** The task is on the device; the server has not answered yet. */ onStored: () => void; onRefused: () => void; onStarted: (missingBefore: boolean) => void } & StartTaskChoices>;

/** The vehicle a task starts with: a registered one, or a plate typed or read, which the server finds or registers. */
type Chosen = Readonly<{ id: string; plate: string | null }>;

function StartTaskForm({ locale, messages, taskTypes, vehicles, participants, branches, taken, chosen, setChosen, peopleOpen, setPeopleOpen, onBusyChange, onTypeChange, onCancel, discarded, onStored, onRefused, onStarted }: FormProps) {
  const tx = useContentText();
  const copy = messages.monitor.work;
  const card = copy.card;
  const record = useRecord();
  const [taskType, setTaskType] = useState<TaskType>("");
  /** The plate's photo. It starts the task, so until then it is only here. */
  const [plate, setPlate] = useState<Readonly<{ blob: Blob; url: string }> | null>(null);
  /** `ask`: the photo did not say which vehicle it is, or the start was refused. */
  const [step, setStep] = useState<"photo" | "reading" | "ask">("photo");
  /** The plate is typed in place, not pressed. */
  const [typing, setTyping] = useState(false);
  const [newPlate, setNewPlate] = useState("");
  const [branchId, setBranchId] = useState(branches?.length === 1 ? branches[0].id : "");
  /** No vehicle to press: the plate is typed from the start, with nothing to go back to (user request 2026-12-30). A list that could not be loaded (null) is not an empty one. */
  const noVehicles = vehicles?.length === 0 && Boolean(branches?.length);
  const typed = typing || noVehicles;
  // A vehicle has one task of a type a day: those that have it are closed here, not refused after the start (user request 2026-12-31).
  const [takenNow, setTakenNow] = useState<TakenTask[] | null>(null);
  const takenCars = useTakenPlates(takenNow ?? taken ?? NONE_TAKEN, taskType);
  const typedTaken = step === "ask" && typed && newPlate !== "" && takenCars.has(plateKey(newPlate));
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusyState] = useState(false);
  /** The readings the type asks for are all given: they belong to the start, which comes by itself. */
  const [readingsGiven, setReadingsGiven] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const localUrls = useRef<string[]>([]);
  /** Raised when what is being read no longer counts: another photo, another type, or the form gone. */
  const reading = useRef(0);
  const canReopen = useCanReopen();
  const chosenType = (taskTypes ?? []).find((option) => option.key === taskType) ?? null;
  const asked = readingsAsked(chosenType?.readings, "before");

  // Release the local previews and the reader when the form closes.
  useEffect(() => () => { reading.current += 1; localUrls.current.forEach((url) => URL.revokeObjectURL(url)); }, []);

  // The page may have been read long ago, and others work on the same vehicles. Without a connection: what the page knows.
  const readTaken = useCallback(() => { loadTakenToday().then((now) => { if (now) setTakenNow(now); }, () => {}); }, []);
  useEffect(readTaken, [readTaken]);

  function setBusy(value: boolean) {
    setBusyState(value);
    onBusyChange(value);
  }

  function chooseType(value: TaskType) {
    if (value === taskType) return;
    setTaskType(value);
    onTypeChange(taskTypes?.find((option) => option.key === value) ?? null);
    setReadingsGiven(false);
    setError(null);
    // Read for the earlier type: whether the vehicle is free depends on the type, so the person says it.
    if (step === "reading") { reading.current += 1; setStep("ask"); }
  }

  /** An unfinished task from before: `FormDraft`. */
  function restore(draft: Readonly<{ taskType: TaskType; typing: boolean; newPlate: string; chosen: readonly string[]; plate: Blob | null }>) {
    if (taskTypes?.some((option) => option.key === draft.taskType)) chooseType(draft.taskType);
    setNewPlate(draft.newPlate);
    setTyping(draft.typing);
    setChosen(draft.chosen.filter((id) => participants?.some((person) => person.id === id)));
    if (draft.plate instanceof Blob) { keepPlate(draft.plate); setStep("ask"); }
  }

  function keepPlate(blob: Blob) {
    const url = URL.createObjectURL(blob);
    localUrls.current.push(url);
    setPlate({ blob, url });
  }

  /** The plate was photographed: its vehicle is found, and the task starts. */
  async function photographed(file: File, framed: boolean) {
    const mine = ++reading.current;
    setError(null);
    setStep("reading");
    const photo = framed ? file : await compressImage(file).catch(() => null);
    if (mine !== reading.current) return;
    if (!photo) { setStep(plate ? "ask" : "photo"); return setError(copy.errors.invalidFile); }
    keepPlate(photo);
    const readings = await readPlate(photo, framed);
    if (mine !== reading.current) return;
    const vehicle = vehicleRead(readings, vehicles ?? []);
    if (vehicle && !takenCars.has(plateKey(vehicle.plate))) return start({ id: vehicle.id, plate: vehicle.plate }, photo);
    // Not one of the branch's vehicles, or not read: never guessed, the person says which it is.
    const guess = vehicle ? "" : plateRead(readings);
    setNewPlate(guess);
    setTyping(guess !== "" && Boolean(branches?.length));
    setError(vehicle ? copy.errors.duplicateTask : null);
    setStep("ask");
  }

  function confirmTyped(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step !== "ask" || !typed || typedTaken || !plate) return;
    if (newPlate === "") return setError(copy.errors.vehicleRequired);
    void start({ id: NEW_VEHICLE, plate: newPlate }, plate.blob);
  }

  async function start(vehicle: Chosen, photo: Blob) {
    if (busy || taskType === "") return;
    const fields = formRef.current;
    if (!fields) return;
    if (asked.length > 0 && !fields.reportValidity()) return setStep("ask");
    const data = new FormData();
    data.set("taskType", taskType);
    data.set("vehicleId", vehicle.id);
    if (vehicle.id === NEW_VEHICLE) { data.set("newPlate", vehicle.plate ?? ""); data.set("newBranchId", branchId); }
    for (const id of chosen) data.append("participantIds", id);
    for (const [name, value] of new FormData(fields).entries()) if (name.startsWith("reading-")) data.set(name, value);
    setBusy(true);
    setError(null);
    const refused = (code: string | undefined, message?: string) => {
      if (code === "duplicateTask") readTaken();
      setError(message ?? copy.errors[(code && code in copy.errors ? code : "failed") as WorkError]);
      setStep("ask");
    };
    if (record) {
      const sent = await record(startOps(data, vehicle, photo), { draft: "work.start", onStored, onForm: canReopen }).catch(() => null);
      setBusy(false);
      if (sent?.ok) return onStarted(false);
      refused(sent?.error, sent?.message);
      return onRefused();
    }
    try {
      const response = await fetch("/api/work-reports", { method: "POST", body: data, credentials: "same-origin" });
      const body = (await response.json().catch(() => ({}))) as { error?: string; id?: string };
      if (!response.ok || !body.id) return refused(body.error);
      // The task exists now; its plate's photo follows.
      setProgress(fill(copy.uploading, { done: 1, total: 1 }));
      onStarted(!(await uploadTaskPhoto(body.id, "plate", photo)).ok);
    } catch {
      refused("failed");
    } finally {
      setProgress(null);
      setBusy(false);
    }
  }

  /** The task with the photo of its plate, kept on the device together: both or nothing. */
  function startOps(data: FormData, vehicle: Chosen, photo: Blob): NewOp[] {
    const id = crypto.randomUUID();
    const opId = crypto.randomUUID();
    const value = (name: string) => String(data.get(name) ?? "");
    return [
      {
        id: opId, kind: "work.start", entityId: id, label: [taskTypeName(taskType, chosenType?.names ?? null, locale, messages.monitor.taskTypes), vehicle.plate].filter(Boolean).join(" · "),
        payload: {
          taskType, vehicleId: value("vehicleId"), newPlate: value("newPlate"), newBranchId: value("newBranchId"), participantIds: chosen,
          readings: Object.fromEntries([...data.entries()].filter(([name]) => name.startsWith("reading-")).map(([name, entry]) => [name.slice(8), entry])),
        },
        view: {
          vehicle: vehicle.plate, minPhotos: chosenType?.minPhotos ?? null, taskTypeNames: chosenType?.names ?? null, allottedMinutes: chosenType?.allottedMinutes ?? null, readingRule: chosenType?.readings,
          participants: (participants ?? []).filter((person) => chosen.includes(person.id)).map((person) => person.name),
        },
      },
      { kind: "work.photo", entityId: id, payload: { phase: "plate" }, files: [{ field: "photo", blob: photo, name: "photo.jpg" }], label: vehicle.plate, needs: [opId] },
    ];
  }

  const refusal = typedTaken ? copy.errors.duplicateTask : error;
  const canType = Boolean(branches && branches.length > 0);
  return (
    <form ref={formRef} className="fleet-form task-form" onSubmit={confirmTyped} aria-busy={busy || undefined}
      onInput={() => setReadingsGiven([...(formRef.current?.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name^="reading-"]') ?? [])].every((field) => field.checkValidity()))}>
      <fieldset className="fleet-fieldset" disabled={busy}>
        {/* The dialog keeps one size; only this part scrolls (user request 2026-12-29). */}
        <div className="task-scroll">
          <div className="task-rows task-card-rows">
            <FormDraft name="work.start" state={{ taskType, typing, newPlate, chosen, plate: plate?.blob ?? null }} restore={restore} discarded={discarded} />
            <StepRow id="type" title={copy.steps.chooseType} required>
              <TypePicker messages={messages} locale={locale} types={taskTypes ?? []} chosen={taskType} onChange={chooseType} />
            </StepRow>

            {asked.length > 0 ? (
              <StepRow id="readings" title={copy.readings.titleBefore} required>
                <ReadingFields key={taskType} messages={messages} phase="before" asked={asked} />
              </StepRow>
            ) : null}

            {step === "ask" ? (
              <StepRow id="vehicle" title={copy.steps.chooseVehicle} required>
                {/* One place for why it did not start: not read, to be checked, or refused. */}
                {refusal ? <p className="task-ask is-refused" role="alert">{refusal}</p> : <p className="task-ask" role="status">{typed && newPlate ? card.checkPlate : card.notRead}</p>}
                {/* The cars stay in their place, unseen, while a plate is typed over them: the row keeps its height. */}
                <div className={`task-swap${typed ? " is-new" : ""}`}>
                  <VehiclePicker messages={messages} vehicles={vehicles} taken={takenCars} canAdd={canType} chosen="" onChange={(id) => {
                    if (id === NEW_VEHICLE) { setTyping(true); return setError(null); }
                    if (plate) void start({ id, plate: vehicles?.find((choice) => choice.id === id)?.plate ?? null }, plate.blob);
                  }} />
                  {typed ? (
                    <div className="task-new-vehicle">
                      <PlateInput key={plate?.url} id="task-new-plate" label={copy.newVehicle.plate} copy={messages.fleet.plateInput} defaultValue={newPlate} onChange={setNewPlate} autoFocus={typing && !newPlate} />
                      {noVehicles ? null : <button type="button" className="task-new-vehicle-back" onClick={() => { setTyping(false); setNewPlate(""); }} aria-label={copy.newVehicle.back} title={copy.newVehicle.back}><CloseIcon size={16} /></button>}
                      {/* The vehicle joins the account's own branch, so there is nothing to choose (user request 2026-12-23); only a Car Wash has several (Sakaka). The server checks it again. */}
                      {branches?.length === 1 ? null : (
                        <select className="select" required value={branchId} onChange={(event) => setBranchId(event.currentTarget.value)} aria-label={copy.newVehicle.branch}>
                          <option value="" disabled>{copy.newVehicle.branch}</option>
                          {(branches ?? []).map((branch) => <option key={branch.id} value={branch.id}>{tx(branch.name)}</option>)}
                        </select>
                      )}
                      <button type="submit" className="btn primary task-confirm-plate" disabled={newPlate === "" || typedTaken}><CheckIcon />{card.confirmPlate}</button>
                    </div>
                  ) : null}
                </div>
              </StepRow>
            ) : null}

            <StepRow id="photos" title={card.plate} required>
              <PlateStage messages={messages} photo={plate?.url ?? null} taken={typedTaken || error === copy.errors.duplicateTask} busy={busy ? copy.starting : step === "reading" ? card.reading : null}
                disabledHint={taskType === "" ? card.chooseFirst : asked.length > 0 && !readingsGiven ? card.readingsFirst : null}
                onPhoto={(file, framed) => void photographed(file, framed)} />
            </StepRow>
          </div>
        </div>

        {refusal && step !== "ask" ? <p className="notice tone-danger" role="alert">{refusal}</p> : null}
        {/* Only what can be pressed now, each named by what it does (user request 2027-01-02): "Finish" and "Problem" come with the running task. */}
        <ModalActions className="task-card-actions">
          {progress ? <small className="field-hint" role="status">{progress}</small> : null}
          {/* The task has been started by its photo: nothing left to cancel (user request 2027-01-02). */}
          {step === "reading" || busy ? null : <button className="btn secondary task-cancel" type="button" onClick={onCancel}><CancelIcon />{messages.fleet.common.cancel}</button>}
        </ModalActions>
      </fieldset>
      <FleetModal open={peopleOpen} onClose={() => setPeopleOpen(false)} titleId="task-people-title" title={copy.steps.choosePeople} wide icon={<PersonIcon size={28} />} className="task-people-modal">
        <PeoplePicker messages={messages} people={participants ?? []} chosen={chosen} onChange={setChosen} />
        <ModalActions><button type="button" className="btn primary" onClick={() => setPeopleOpen(false)}><CheckIcon />{card.ok}</button></ModalActions>
      </FleetModal>
    </form>
  );
}
