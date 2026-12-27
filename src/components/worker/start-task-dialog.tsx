"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClipboardIcon, PlayIcon, PlusIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { IconSelect } from "@/components/fleet/icon-select";
import { MultiSelect } from "@/components/fleet/multi-select";
import { PlateInput } from "@/components/fleet/plate-input";
import { TaskTypeIcon } from "@/components/excellence/task-type-icon";
import { isHandover, MAX_PARTICIPANTS, MAX_PHOTOS, NEW_VEHICLE, photoRuleText, readingsAsked, taskTypeName, VOICE_MAX_BYTES, type TaskType, type TaskTypeOption, type WorkError } from "@/features/work/model";
import type { NewOp } from "@/features/offline/client/db";
import type { Locale } from "@/i18n/config";
import type { BranchChoice, ParticipantChoice, VehicleChoice } from "@/features/work/server";
import type { Messages } from "@/i18n/types";
import { ReadingFields } from "./reading-fields";
import { TaskPhotoField, uploadTaskPhoto } from "./task-photos";
import { compressImage } from "@/components/media/compress-image";
import { CarIcon, CloseIcon, GearIcon, PeopleIcon } from "./task-icons";
import { DescriptionComposer } from "./voice-recorder";
import { useViewOnly } from "@/components/layout/view-only";
import { useContentText } from "@/components/i18n/content-text";
import { useOffline } from "@/components/offline/offline-provider";
import { FormDraft } from "@/components/offline/form-draft";
import { useRecord, useRefresh } from "@/components/offline/use-local";

/** `taskTypes`: the types the Admin has not hidden (built-in and added ones). */
export type StartTaskChoices = Readonly<{ vehicles: VehicleChoice[] | null; participants: ParticipantChoice[] | null; branches: BranchChoice[] | null; taskTypes: TaskTypeOption[] | null }>;

/**
 * "+ Add new task": choose the type and the vehicle (or add a new one, offered
 * first), describe the work if useful (typed or a voice note), the other Workers taking part, add the
 * "before" photos and the readings the type asks for, then "Start". The server records the start time; the task
 * is finished later from its row with the "after" photos. Returns the
 * trigger button and the dialog and toast to render.
 */
export function useStartTaskDialog({ locale, messages, vehicles, participants, branches, taskTypes }: Readonly<{ locale: Locale; messages: Messages } & StartTaskChoices>) {
  const refresh = useRefresh();
  const offline = useOffline();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Viewing another account: no "add new task" (QA P4; the server refuses the write anyway).
  const viewOnly = useViewOnly();

  const button = viewOnly ? null : (
    <button type="button" className="btn primary" onClick={() => setOpen(true)}><PlusIcon />{messages.monitor.workerDashboard.addTask}</button>
  );

  const node = (
    <>
      <FleetModal
        open={open}
        onClose={() => setOpen(false)}
        titleId="worker-start-task-title"
        title={messages.monitor.work.title}
        description={messages.monitor.work.description}
        wide
        busy={busy}
        icon={<ClipboardIcon />}
        className="task-modal"
      >
        {open ? (
          <StartTaskForm
            locale={locale}
            messages={messages}
            taskTypes={taskTypes}
            vehicles={vehicles}
            participants={participants}
            branches={branches}
            onBusyChange={setBusy}
            onCancel={() => setOpen(false)}
            onStarted={(missingBefore, saved) => {
              setOpen(false);
              toast.show(saved && offline ? offline.copy.saved.toast : missingBefore ? messages.monitor.work.startedMissingBefore : messages.monitor.work.started);
              refresh(true);
            }}
          />
        ) : null}
      </FleetModal>
      {toast.node}
    </>
  );

  /** Opens the dialog (a paused task just made room for a higher-priority one). */
  const show = () => { if (!viewOnly) setOpen(true); };

  return { button, node, show };
}

type FormProps = Readonly<{ locale: Locale; messages: Messages; onBusyChange: (busy: boolean) => void; onCancel: () => void; onStarted: (missingBefore: boolean, /** On this device only, for now. */ saved?: boolean) => void } & StartTaskChoices>;

function StartTaskForm({ locale, messages, taskTypes, vehicles, participants, branches, onBusyChange, onCancel, onStarted }: FormProps) {
  const tx = useContentText();
  const copy = messages.monitor.work;
  const record = useRecord();
  const [taskType, setTaskType] = useState<TaskType>("");
  const [voice, setVoice] = useState<Blob | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  // A vehicle id, "" (none chosen) or NEW_VEHICLE (plate and branch typed in place).
  const [vehicle, setVehicle] = useState("");
  const [newPlate, setNewPlate] = useState("");
  const [before, setBefore] = useState<{ blob: Blob; url: string }[]>([]);
  const [keptVoice, setKeptVoice] = useState<{ voice: Blob | null } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusyState] = useState(false);
  const localUrls = useRef<string[]>([]);
  // Photos needed by the chosen type, set per type by the Admin (built-in types: fixed).
  const chosenType = (taskTypes ?? []).find((option) => option.key === taskType) ?? null;
  const minimums = chosenType?.minPhotos ?? null;
  const min = minimums ? minimums.before : null;
  // The type's target time (2026-12-12), shown so the Worker knows it; it never blocks the task.
  const allottedHint = chosenType?.allottedMinutes ? ` ${fill(copy.allottedHint, { minutes: formatters(locale).number(chosenType.allottedMinutes) })}` : "";

  const photoHint = taskType === "" || !minimums
    ? copy.chooseTypeHint
    : `${photoRuleText(minimums, copy, fill)}${isHandover(taskType) ? ` ${copy.handoverNote}` : ""}${allottedHint}`;

  // Release the local previews when the form closes.
  useEffect(() => () => localUrls.current.forEach((url) => URL.revokeObjectURL(url)), []);

  function setBusy(value: boolean) {
    setBusyState(value);
    onBusyChange(value);
  }

  /** An unfinished task from before: `FormDraft`. */
  function restore(draft: Readonly<{ taskType: TaskType; vehicle: string; newPlate: string; chosen: string[]; photos: Blob[]; voice: Blob | null }>) {
    setTaskType(taskTypes?.some((option) => option.key === draft.taskType) ? draft.taskType : "");
    setVehicle(draft.vehicle === NEW_VEHICLE || vehicles?.some((choice) => choice.id === draft.vehicle) ? draft.vehicle : "");
    setNewPlate(draft.newPlate);
    setChosen(draft.chosen.filter((id) => participants?.some((person) => person.id === id)));
    const photos = draft.photos.map((blob) => ({ blob, url: URL.createObjectURL(blob) }));
    localUrls.current.push(...photos.map((photo) => photo.url));
    setBefore(photos);
    setKeptVoice({ voice: draft.voice });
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
      const added = shrunk.slice(0, Math.max(0, MAX_PHOTOS - before.length)).map((blob) => ({ blob, url: URL.createObjectURL(blob) }));
      localUrls.current.push(...added.map((photo) => photo.url));
      setBefore((current) => [...current, ...added]);
    } finally {
      setPreparing(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || preparing) return;
    if (taskType === "") {
      setError(copy.errors.invalidTaskType);
      document.getElementById("task-type")?.focus();
      return;
    }
    const data = new FormData(event.currentTarget);
    if (voice) {
      data.delete("title");
      if (voice.size > VOICE_MAX_BYTES) return setError(copy.errors.voiceTooLarge);
      data.set("voice", voice, "voice");
    }
    if (min !== null && before.length < min) return setError(copy.errors.beforePhotosRequired);
    setBusy(true);
    setError(null);
    if (record) {
      const sent = await record(startOps(data), { draft: "work.start" }).catch(() => null);
      setBusy(false);
      if (!sent?.ok) return setError(sent?.message ?? copy.errors[(sent && sent.error in copy.errors ? sent.error : "failed") as WorkError]);
      return onStarted(false, sent.saved);
    }
    try {
      const response = await fetch("/api/work-reports", { method: "POST", body: data, credentials: "same-origin" });
      const body = (await response.json().catch(() => ({}))) as { error?: string; id?: string };
      if (!response.ok || !body.id) {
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
          taskType, vehicleId: value("vehicleId"), newPlate: value("newPlate"), newBranchId: value("newBranchId"), title: value("title"), participantIds,
          readings: Object.fromEntries([...data.entries()].filter(([name]) => name.startsWith("reading-")).map(([name, entry]) => [name.slice(8), entry])),
        },
        files: voice ? [{ field: "voice", blob: voice, name: "voice" }] : [],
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
        <FormDraft name="work.start" state={{ taskType, vehicle, newPlate, chosen, photos: before.map((photo) => photo.blob), voice }} restore={restore} />
        <div className="task-card-grid">
          <TaskCard icon={<GearIcon />} label={copy.fields.taskType} required htmlFor="task-type">
            <IconSelect
              id="task-type"
              name="taskType"
              required
              value={taskType}
              placeholder={copy.chooseTaskType}
              choices={(taskTypes ?? []).map((option) => ({ id: option.key, label: tx(taskTypeName(option.key, option.names, locale, messages.monitor.taskTypes)), icon: <TaskTypeIcon type={option.key} imageUrl={option.imageUrl} /> }))}
              onChange={(value) => { setTaskType(value); if (error === copy.errors.invalidTaskType) setError(null); }}
              invalid={error === copy.errors.invalidTaskType}
              disabled={busy}
            />
          </TaskCard>
          <TaskCard icon={<CarIcon />} label={copy.fields.vehicle} required htmlFor={vehicle === NEW_VEHICLE ? "task-new-plate" : "task-vehicle"}>
            {vehicle === NEW_VEHICLE ? (
              <div className="task-new-vehicle">
                <input type="hidden" name="vehicleId" value={NEW_VEHICLE} />
                <PlateInput id="task-new-plate" name="newPlate" label={copy.newVehicle.plate} copy={messages.fleet.plateInput} defaultValue={newPlate} onChange={setNewPlate} autoFocus={!newPlate} />
                <button type="button" className="task-new-vehicle-back" onClick={() => setVehicle("")} aria-label={copy.newVehicle.back} title={copy.newVehicle.back}><CloseIcon size={16} /></button>
                {/* The vehicle joins the account's own branch, so there is nothing to choose (user request 2026-12-23); only a Car Wash has several (Sakaka). The server checks it again. */}
                {branches?.length === 1 ? <input type="hidden" name="newBranchId" value={branches[0].id} /> : (
                  <select className="select" name="newBranchId" required defaultValue="" aria-label={copy.newVehicle.branch}>
                    <option value="" disabled>{copy.newVehicle.branch}</option>
                    {(branches ?? []).map((branch) => <option key={branch.id} value={branch.id}>{tx(branch.name)}</option>)}
                  </select>
                )}
              </div>
            ) : (
              <select id="task-vehicle" className="select" name="vehicleId" required value={vehicle} onChange={(event) => setVehicle(event.currentTarget.value)}>
                <option value="" disabled>{copy.fields.chooseVehicle}</option>
                {/* "Add a vehicle" is the first choice, before the registered vehicles (user request 2026-12-19). */}
                {branches && branches.length > 0 ? <option value={NEW_VEHICLE}>＋ {copy.newVehicle.add}</option> : null}
                {(vehicles ?? []).map((choice) => <option key={choice.id} value={choice.id}>{choice.plate}{choice.branch ? ` · ${tx(choice.branch)}` : ""}</option>)}
              </select>
            )}
          </TaskCard>
        </div>

        <ParticipantPicker messages={messages} choices={participants} chosen={chosen} onChange={setChosen} disabled={busy} />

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

        <ReadingFields key={taskType} messages={messages} phase="before" asked={readingsAsked(chosenType?.readings, "before")} />

        <div className="field">
          <span className="field-label task-label" id="work-performed-label">{copy.fields.description}</span>
          <DescriptionComposer messages={messages} labelId="work-performed-label" required={false} disabled={busy} onVoiceChange={setVoice} restored={keptVoice} />
        </div>

        {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        <ModalActions>
          {progress ? <small className="field-hint" role="status">{progress}</small> : null}
          <button className="btn primary task-start" type="submit" aria-busy={busy || undefined} disabled={preparing}>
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

/** A tinted card: icon and label on top, one control below (the design's top row). */
function TaskCard({ icon, label, required, htmlFor, children }: Readonly<{ icon: ReactNode; label: string; required?: boolean; htmlFor: string; children: ReactNode }>) {
  return (
    <div className="task-card">
      <label className="task-card-label" htmlFor={htmlFor}>
        <span className="task-card-icon" aria-hidden="true">{icon}</span>
        {label}{required ? <> <span className="required">*</span></> : null}
      </label>
      {children}
    </div>
  );
}

/**
 * Multi-select of the other Workers of the task's branches (own branch; every
 * Sakaka branch for a Car Wash account): chosen names as removable chips, a
 * dropdown of checkboxes (overlaid, so nothing below moves) and a count pill.
 * Chosen ids are sent as hidden `participantIds` fields; the server checks
 * every id against those Workers. The "Car wash — add a name" entry was
 * removed (user request 2026-12-19).
 */
function ParticipantPicker({ messages, choices, chosen, onChange, disabled }: Readonly<{ messages: Messages; choices: ParticipantChoice[] | null; chosen: string[]; onChange: (ids: string[]) => void; disabled?: boolean }>) {
  const copy = messages.monitor.work;
  const labelId = useId();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const canOpen = !disabled && choices !== null && choices.length > 0;

  return (
    <div className="task-card task-card-wide" ref={root}>
      <span className="task-card-label" id={labelId} onClick={() => { if (canOpen) setOpen(!open); }}>
        <span className="task-card-icon" aria-hidden="true"><PeopleIcon /></span>
        {copy.fields.participants}
      </span>
      <div className="task-participants-row">
        <MultiSelect
          labelledBy={labelId}
          choices={choices?.map((person) => ({ id: person.id, label: person.name })) ?? null}
          chosen={chosen}
          onChange={onChange}
          max={MAX_PARTICIPANTS}
          placeholder={copy.participantsPlaceholder}
          emptyText={copy.fields.noParticipants}
          removeLabel={(name) => fill(copy.removeParticipant, { name })}
          hiddenName="participantIds"
          disabled={disabled}
          open={open}
          onOpenChange={setOpen}
          containerRef={root}
        />
        <span className="task-pill"><PeopleIcon size={18} /> {fill(copy.participantPill, { count: chosen.length })}</span>
      </div>
    </div>
  );
}
