"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClipboardIcon, PlayIcon, PlusIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { PlateInput } from "@/components/fleet/plate-input";
import { isHandover, NEW_VEHICLE, photoLimit, photoRuleText, readingsAsked, taskTypeName, type TakenTask, type TaskType, type TaskTypeOption, type WorkError } from "@/features/work/model";
import { loadTakenToday } from "@/features/work/actions";
import { plateKey } from "@/features/vehicles/plate";
import type { NewOp } from "@/features/offline/client/db";
import type { Locale } from "@/i18n/config";
import type { BranchChoice, ParticipantChoice, VehicleChoice } from "@/features/work/server";
import type { Messages } from "@/i18n/types";
import { ReadingFields } from "./reading-fields";
import { TaskPhotoField, uploadTaskPhoto } from "./task-photos";
import { compressImage } from "@/components/media/compress-image";
import { PeoplePicker, StepRow, TypePicker, VehiclePicker } from "./start-task-steps";
import { CloseIcon } from "./task-icons";
import { useViewOnly } from "@/components/layout/view-only";
import { useContentText } from "@/components/i18n/content-text";
import { useOffline } from "@/components/offline/offline-provider";
import { FormDraft } from "@/components/offline/form-draft";
import { useCanReopen, useRecord, useRefresh, useTakenPlates } from "@/components/offline/use-local";

/** `taskTypes`: the types the Admin has not hidden (built-in and added ones). */
export type StartTaskChoices = Readonly<{ vehicles: VehicleChoice[] | null; participants: ParticipantChoice[] | null; branches: BranchChoice[] | null; taskTypes: TaskTypeOption[] | null; /** Today's tasks on these vehicles, when the page was read. */ taken: TakenTask[] | null }>;

/**
 * "+ Add new task": press the type's picture and the vehicle's plate (the last ones first, any other by typing its
 * number, or add a new one; user request 2026-12-29: quicker to fill in), the other Workers taking part, add the
 * "before" photos and the readings the type asks for, then "Start". The server records the start time; the task
 * is finished later from its row with the "after" photos. With offline work on, the dialog closes as soon as the task
 * is on the device: the photos are sent behind it, and a refusal opens it again with everything in it. Returns the
 * trigger button and the dialog and toast to render. The description field was removed (user request 2026-12-29); the
 * server still takes one, for tasks kept on a device before that.
 */
export function useStartTaskDialog({ locale, messages, vehicles, participants, branches, taskTypes, taken }: Readonly<{ locale: Locale; messages: Messages } & StartTaskChoices>) {
  const refresh = useRefresh();
  const offline = useOffline();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  /** On the device, and closed; the form stays until the server has answered. */
  const [sending, setSending] = useState(false);
  /** Said already when it was kept on the device: without a connection the answer after it must not say something else. */
  const told = useRef(false);
  /** Closed by the person: what was chosen goes with it (user request 2026-12-29). A browser that closes by itself still loses nothing. */
  const closed = useRef(false);
  const setShown = (shown: boolean) => { closed.current = !shown; setOpen(shown); };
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
        title={messages.monitor.work.title}
        description={messages.monitor.work.description}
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
            onBusyChange={setBusy}
            onCancel={() => setShown(false)}
            discarded={() => closed.current}
            onStored={() => {
              told.current = true;
              setSending(true);
              setOpen(false);
              toast.show(offline && !offline.state.online ? offline.copy.saved.toast : messages.monitor.work.started);
            }}
            onRefused={() => {
              told.current = false;
              setSending(false);
              setShown(true);
            }}
            onStarted={(missingBefore) => {
              setSending(false);
              setOpen(false);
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

type FormProps = Readonly<{ locale: Locale; messages: Messages; onBusyChange: (busy: boolean) => void; onCancel: () => void; /** Whether the person closed the form themselves. */ discarded: () => boolean; /** The task is on the device; the server has not answered yet. */ onStored: () => void; onRefused: () => void; onStarted: (missingBefore: boolean) => void } & StartTaskChoices>;

function StartTaskForm({ locale, messages, taskTypes, vehicles, participants, branches, taken, onBusyChange, onCancel, discarded, onStored, onRefused, onStarted }: FormProps) {
  const tx = useContentText();
  const copy = messages.monitor.work;
  const record = useRecord();
  const [taskType, setTaskType] = useState<TaskType>("");
  const [chosen, setChosen] = useState<string[]>([]);
  // A vehicle id, "" (none chosen) or NEW_VEHICLE (plate and branch typed in place).
  const [picked, setVehicle] = useState("");
  /** No vehicle to press: the plate is typed from the start, with nothing to go back to (user request 2026-12-30). A list that could not be loaded (null) is not an empty one. */
  const noVehicles = vehicles?.length === 0 && Boolean(branches?.length);
  const [newPlate, setNewPlate] = useState("");
  // A vehicle has one task of a type a day: those that have it are closed here, not refused after the start (user request 2026-12-31).
  const [takenNow, setTakenNow] = useState<TakenTask[] | null>(null);
  const takenCars = useTakenPlates(takenNow ?? taken ?? NONE_TAKEN, taskType);
  const pickedPlate = vehicles?.find((choice) => choice.id === picked)?.plate;
  // Chosen before the type, or taken by someone meanwhile: no longer chosen.
  const vehicle = noVehicles ? NEW_VEHICLE : pickedPlate && takenCars.has(plateKey(pickedPlate)) ? "" : picked;
  const typedTaken = vehicle === NEW_VEHICLE && newPlate !== "" && takenCars.has(plateKey(newPlate));
  const [before, setBefore] = useState<{ blob: Blob; url: string }[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusyState] = useState(false);
  const localUrls = useRef<string[]>([]);
  const canReopen = useCanReopen();
  // Photos needed by the chosen type, set per type by the Admin (built-in types: fixed).
  const chosenType = (taskTypes ?? []).find((option) => option.key === taskType) ?? null;
  const minimums = chosenType?.minPhotos ?? null;
  const min = minimums ? minimums.before : null;
  const asked = readingsAsked(chosenType?.readings, "before");
  // The type's target time (2026-12-12), shown so the Worker knows it; it never blocks the task.
  const allottedHint = chosenType?.allottedMinutes ? ` ${fill(copy.allottedHint, { minutes: formatters(locale).number(chosenType.allottedMinutes) })}` : "";

  const photoHint = taskType === "" || !minimums
    ? copy.chooseTypeHint
    : `${photoRuleText(minimums, copy, fill)}${isHandover(taskType) ? ` ${copy.handoverNote}` : ""}${allottedHint}`;

  // Release the local previews when the form closes.
  useEffect(() => () => localUrls.current.forEach((url) => URL.revokeObjectURL(url)), []);

  // The page may have been read long ago, and others work on the same vehicles. Without a connection: what the page knows.
  const readTaken = useCallback(() => { loadTakenToday().then((now) => { if (now) setTakenNow(now); }, () => {}); }, []);
  useEffect(readTaken, [readTaken]);

  function setBusy(value: boolean) {
    setBusyState(value);
    onBusyChange(value);
  }

  function chooseType(value: TaskType) {
    setTaskType(value);
    if (error === copy.errors.invalidTaskType || error === copy.errors.duplicateTask) setError(null);
  }

  function chooseVehicle(value: string) {
    setVehicle(value);
    if (error === copy.errors.vehicleRequired || error === copy.errors.duplicateTask) setError(null);
  }

  /** An unfinished task from before: `FormDraft`. */
  function restore(draft: Readonly<{ taskType: TaskType; vehicle: string; newPlate: string; chosen: string[]; photos: Blob[] }>) {
    setTaskType(taskTypes?.some((option) => option.key === draft.taskType) ? draft.taskType : "");
    setVehicle(draft.vehicle === NEW_VEHICLE || vehicles?.some((choice) => choice.id === draft.vehicle) ? draft.vehicle : "");
    setNewPlate(draft.newPlate);
    setChosen(draft.chosen.filter((id) => participants?.some((person) => person.id === id)));
    const photos = draft.photos.map((blob) => ({ blob, url: URL.createObjectURL(blob) }));
    localUrls.current.push(...photos.map((photo) => photo.url));
    setBefore(photos);
  }

  function removeBefore(index: number) {
    setBefore((current) => {
      const photo = current[index];
      if (photo) URL.revokeObjectURL(photo.url);
      return current.filter((_, position) => position !== index);
    });
  }

  async function addBefore(files: File[]) {
    setPreparing(true);
    try {
      const compressed = await Promise.all(files.map((file) => compressImage(file).catch(() => null)));
      const shrunk = compressed.filter((blob): blob is File => blob !== null);
      if (shrunk.length < files.length) setError(copy.errors.invalidFile);
      const added = shrunk.slice(0, Math.max(0, photoLimit(min) - before.length)).map((blob) => ({ blob, url: URL.createObjectURL(blob) }));
      localUrls.current.push(...added.map((photo) => photo.url));
      setBefore((current) => [...current, ...added]);
    } finally {
      setPreparing(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || preparing || typedTaken) return;
    if (taskType === "") {
      setError(copy.errors.invalidTaskType);
      document.getElementById("task-type")?.focus();
      return;
    }
    if (vehicle === "") {
      setError(copy.errors.vehicleRequired);
      document.getElementById("task-vehicle")?.focus();
      return;
    }
    const data = new FormData(event.currentTarget);
    if (min !== null && before.length < min) return setError(copy.errors.beforePhotosRequired);
    // Photos taken for one type of task, then another type chosen that asks for fewer.
    if (before.length > photoLimit(min)) return setError(fill(copy.photosOver, { max: photoLimit(min), count: before.length - photoLimit(min) }));
    setBusy(true);
    setError(null);
    if (record) {
      const sent = await record(startOps(data), { draft: "work.start", onStored, onForm: canReopen }).catch(() => null);
      setBusy(false);
      if (sent?.ok) return onStarted(false);
      if (sent?.error === "duplicateTask") readTaken();
      setError(sent?.message ?? copy.errors[(sent && sent.error in copy.errors ? sent.error : "failed") as WorkError]);
      return onRefused();
    }
    try {
      const response = await fetch("/api/work-reports", { method: "POST", body: data, credentials: "same-origin" });
      const body = (await response.json().catch(() => ({}))) as { error?: string; id?: string };
      if (!response.ok || !body.id) {
        if (body.error === "duplicateTask") readTaken();
        setError(copy.errors[(body.error && body.error in copy.errors ? body.error : "failed") as WorkError]);
        return;
      }
      // The task exists now; upload the "before" photos one by one. Any that
      // fail can be added again from "Finish task", which also enforces the minimum.
      let failed = false;
      for (const [index, { blob: photo }] of before.entries()) {
        setProgress(fill(copy.uploading, { done: index + 1, total: before.length }));
        const result = await uploadTaskPhoto(body.id, "before", photo);
        if (!result.ok) failed = true;
      }
      onStarted(failed);
    } catch {
      setError(copy.errors.failed);
    } finally {
      setProgress(null);
      setBusy(false);
    }
  }

  /** The task with its photos, kept on the device together: all of it or nothing. */
  function startOps(data: FormData): NewOp[] {
    const id = crypto.randomUUID();
    const opId = crypto.randomUUID();
    const value = (name: string) => String(data.get(name) ?? "");
    const participantIds = data.getAll("participantIds").map(String);
    const plate = vehicle === NEW_VEHICLE ? value("newPlate") : vehicles?.find((choice) => choice.id === vehicle)?.plate ?? null;
    return [
      {
        id: opId, kind: "work.start", entityId: id, label: [taskTypeName(taskType, chosenType?.names ?? null, locale, messages.monitor.taskTypes), plate].filter(Boolean).join(" · "),
        payload: {
          taskType, vehicleId: value("vehicleId"), newPlate: value("newPlate"), newBranchId: value("newBranchId"), participantIds,
          readings: Object.fromEntries([...data.entries()].filter(([name]) => name.startsWith("reading-")).map(([name, entry]) => [name.slice(8), entry])),
        },
        view: {
          vehicle: plate, minPhotos: minimums, taskTypeNames: chosenType?.names ?? null, allottedMinutes: chosenType?.allottedMinutes ?? null, readingRule: chosenType?.readings,
          participants: (participants ?? []).filter((person) => participantIds.includes(person.id)).map((person) => person.name),
        },
      },
      ...before.map(({ blob }): NewOp => ({ kind: "work.photo", entityId: id, payload: { phase: "before" }, files: [{ field: "photo", blob, name: "photo.jpg" }], label: plate, needs: [opId] })),
    ];
  }

  return (
    <form className="fleet-form task-form" onSubmit={submit} aria-busy={busy || undefined}>
      <fieldset className="fleet-fieldset" disabled={busy}>
        {/* The dialog keeps one size; only this part scrolls (user request 2026-12-29). */}
        <div className="task-scroll">
          <div className="task-rows">
            <FormDraft name="work.start" state={{ taskType, vehicle: picked, newPlate, chosen, photos: before.map((photo) => photo.blob) }} restore={restore} discarded={discarded} />
            <StepRow id="type" title={copy.steps.chooseType} required>
              <TypePicker messages={messages} locale={locale} types={taskTypes ?? []} chosen={taskType} onChange={chooseType} />
            </StepRow>

            <StepRow id="vehicle" title={copy.steps.chooseVehicle} required>
              {/* The cars stay in their place, unseen, while a plate is typed over them: the row keeps its height. */}
              <div className={`task-swap${vehicle === NEW_VEHICLE ? " is-new" : ""}`}>
                <VehiclePicker messages={messages} vehicles={vehicles} taken={takenCars} canAdd={Boolean(branches && branches.length > 0)} chosen={vehicle} onChange={chooseVehicle} />
                {vehicle === NEW_VEHICLE ? (
                  <div className="task-new-vehicle">
                    <PlateInput id="task-new-plate" name="newPlate" label={copy.newVehicle.plate} copy={messages.fleet.plateInput} defaultValue={newPlate} onChange={(value) => { setNewPlate(value); setVehicle(NEW_VEHICLE); }} autoFocus={picked === NEW_VEHICLE && !newPlate} />
                    {noVehicles ? null : <button type="button" className="task-new-vehicle-back" onClick={() => setVehicle("")} aria-label={copy.newVehicle.back} title={copy.newVehicle.back}><CloseIcon size={16} /></button>}
                    {/* The vehicle joins the account's own branch, so there is nothing to choose (user request 2026-12-23); only a Car Wash has several (Sakaka). The server checks it again. */}
                    {branches?.length === 1 ? <input type="hidden" name="newBranchId" value={branches[0].id} /> : (
                      <select className="select" name="newBranchId" required defaultValue="" aria-label={copy.newVehicle.branch}>
                        <option value="" disabled>{copy.newVehicle.branch}</option>
                        {(branches ?? []).map((branch) => <option key={branch.id} value={branch.id}>{tx(branch.name)}</option>)}
                      </select>
                    )}
                  </div>
                ) : null}
              </div>
            </StepRow>

            <StepRow id="people" title={copy.steps.choosePeople}>
              <PeoplePicker messages={messages} people={participants ?? []} chosen={chosen} onChange={setChosen} />
            </StepRow>

            <StepRow id="photos" title={copy.steps.takePhotos} required={Boolean(min)}>
              <TaskPhotoField
                messages={messages}
                title={copy.dropTitleBefore}
                min={min}
                count={before.length}
                previews={before.map((photo) => photo.url)}
                hint={photoHint}
                busyLabel={preparing ? messages.fleet.common.loading : null}
                disabled={busy || preparing || taskType === ""}
                onFiles={addBefore}
                onRemove={removeBefore}
              />
            </StepRow>

            {asked.length > 0 ? (
              <StepRow id="readings" title={copy.readings.titleBefore} required>
                <ReadingFields key={taskType} messages={messages} phase="before" asked={asked} />
              </StepRow>
            ) : null}
          </div>
        </div>

        {typedTaken || error ? <p className="notice tone-danger" role="alert">{typedTaken ? copy.errors.duplicateTask : error}</p> : null}
        <ModalActions>
          {progress ? <small className="field-hint" role="status">{progress}</small> : null}
          <button className="btn primary task-start" type="submit" aria-busy={busy || undefined} disabled={preparing || typedTaken}>
            <PlayIcon />{busy ? copy.starting : copy.startTask}
          </button>
          <button className="btn secondary task-cancel" type="button" onClick={onCancel} disabled={busy}>
            <CancelIcon />{messages.fleet.common.cancel}
          </button>
        </ModalActions>
      </fieldset>
    </form>
  );
}
