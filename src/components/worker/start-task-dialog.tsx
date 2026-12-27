"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClipboardIcon, PlayIcon, PlusIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { IconSelect } from "@/components/fleet/icon-select";
import { MultiSelect } from "@/components/fleet/multi-select";
import { PlateInput } from "@/components/fleet/plate-input";
import { TaskTypeIcon } from "@/components/excellence/task-type-icon";
import { isHandover, MAX_PARTICIPANTS, MAX_PHOTOS, NEW_VEHICLE, photoRuleText, readingsAsked, taskTypeName, VOICE_MAX_BYTES, type TaskType, type TaskTypeOption, type WorkError } from "@/features/work/model";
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
  const router = useRouter();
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
            onStarted={(missingBefore) => {
              setOpen(false);
              toast.show(missingBefore ? messages.monitor.work.startedMissingBefore : messages.monitor.work.started);
              router.refresh();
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

type FormProps = Readonly<{ locale: Locale; messages: Messages; onBusyChange: (busy: boolean) => void; onCancel: () => void; onStarted: (missingBefore: boolean) => void } & StartTaskChoices>;

function StartTaskForm({ locale, messages, taskTypes, vehicles, participants, branches, onBusyChange, onCancel, onStarted }: FormProps) {
  const tx = useContentText();
  const copy = messages.monitor.work;
  const [taskType, setTaskType] = useState<TaskType>("");
  const [voice, setVoice] = useState<Blob | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  // A vehicle id, "" (none chosen) or NEW_VEHICLE (plate and branch typed in place).
  const [vehicle, setVehicle] = useState("");
  const [before, setBefore] = useState<{ blob: Blob; url: string }[]>([]);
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

  return (
    <form className="fleet-form task-form" onSubmit={submit} aria-busy={busy || undefined}>
      <fieldset className="fleet-fieldset" disabled={busy}>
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
                <PlateInput id="task-new-plate" name="newPlate" label={copy.newVehicle.plate} copy={messages.fleet.plateInput} autoFocus />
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
          <DescriptionComposer messages={messages} labelId="work-performed-label" required={false} disabled={busy} onVoiceChange={setVoice} />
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
