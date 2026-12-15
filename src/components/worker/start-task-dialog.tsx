"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClipboardIcon, PlayIcon, PlusIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { CAR_WASH_NAME_MAX, DIFFICULTIES, isHandover, MAX_CAR_WASH_NAMES, MAX_PARTICIPANTS, normalizeCarWashName, MAX_PHOTOS, needsVehicle, NEW_VEHICLE, photoRuleText, taskTypeName, VOICE_MAX_BYTES, type TaskType, type TaskTypeOption, type WorkError } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { BranchChoice, ParticipantChoice, VehicleChoice } from "@/features/work/server";
import type { Messages } from "@/i18n/types";
import { shrinkPhoto, TaskPhotoField, uploadTaskPhoto } from "./task-photos";
import { BarsIcon, CarIcon, ChevronIcon, CloseIcon, GearIcon, PeopleIcon } from "./task-icons";
import { DescriptionComposer } from "./voice-recorder";
import { useViewOnly } from "@/components/layout/view-only";

/** `taskTypes`: the types the Admin has not hidden (built-in and added ones). */
type Choices = Readonly<{ vehicles: VehicleChoice[] | null; participants: ParticipantChoice[] | null; branches: BranchChoice[] | null; taskTypes: TaskTypeOption[] | null }>;

/**
 * "+ Add new task": describe the work (typed or a voice note), choose the
 * type, vehicle, difficulty and the other Workers taking part, add the
 * "before" photos, then "Start". The server records the start time; the task
 * is finished later from its row with the "after" photos. Returns the
 * trigger button and the dialog and toast to render.
 */
export function useStartTaskDialog({ locale, messages, vehicles, participants, branches, taskTypes }: Readonly<{ locale: Locale; messages: Messages } & Choices>) {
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

  return { button, node };
}

type FormProps = Readonly<{ locale: Locale; messages: Messages; onBusyChange: (busy: boolean) => void; onCancel: () => void; onStarted: (missingBefore: boolean) => void } & Choices>;

function StartTaskForm({ locale, messages, taskTypes, vehicles, participants, branches, onBusyChange, onCancel, onStarted }: FormProps) {
  const copy = messages.monitor.work;
  const [taskType, setTaskType] = useState<TaskType>("");
  const [voice, setVoice] = useState<Blob | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [carWash, setCarWash] = useState<string[]>([]);
  // A vehicle id, "" (none chosen) or NEW_VEHICLE (plate and branch typed in place).
  const [vehicle, setVehicle] = useState("");
  const [before, setBefore] = useState<{ blob: Blob; url: string }[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusyState] = useState(false);
  const localUrls = useRef<string[]>([]);
  const vehicleRequired = taskType !== "" && needsVehicle(taskType);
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
      const shrunk = await Promise.all(files.map((file) => shrinkPhoto(file)));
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
            <select id="task-type" className="select" name="taskType" required value={taskType} onChange={(event) => setTaskType(event.currentTarget.value)}>
              <option value="" disabled>{copy.chooseTaskType}</option>
              {(taskTypes ?? []).map((option) => <option key={option.key} value={option.key}>{taskTypeName(option.key, option.names, locale, messages.monitor.taskTypes)}</option>)}
            </select>
          </TaskCard>
          <TaskCard icon={<CarIcon />} label={copy.fields.vehicle} required={vehicleRequired} htmlFor={vehicle === NEW_VEHICLE ? "task-new-plate" : "task-vehicle"}>
            {vehicle === NEW_VEHICLE ? (
              <div className="task-new-vehicle">
                <input type="hidden" name="vehicleId" value={NEW_VEHICLE} />
                <input id="task-new-plate" className="input" name="newPlate" required minLength={2} maxLength={20} placeholder={copy.newVehicle.plate} aria-label={copy.newVehicle.plate} autoComplete="off" autoFocus />
                <select className="select" name="newBranchId" required defaultValue={branches?.length === 1 ? branches[0].id : ""} aria-label={copy.newVehicle.branch}>
                  <option value="" disabled>{copy.newVehicle.branch}</option>
                  {(branches ?? []).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                </select>
                <button type="button" className="task-new-vehicle-back" onClick={() => setVehicle("")} aria-label={copy.newVehicle.back} title={copy.newVehicle.back}><CloseIcon size={16} /></button>
              </div>
            ) : (
              <select id="task-vehicle" className="select" name="vehicleId" required={vehicleRequired} value={vehicle} onChange={(event) => setVehicle(event.currentTarget.value)}>
                <option value="" disabled={vehicleRequired}>{vehicleRequired ? copy.fields.chooseVehicle : copy.fields.noVehicle}</option>
                {(vehicles ?? []).map((choice) => <option key={choice.id} value={choice.id}>{choice.plate}{choice.branch ? ` · ${choice.branch}` : ""}</option>)}
                {branches && branches.length > 0 ? <option value={NEW_VEHICLE}>＋ {copy.newVehicle.add}</option> : null}
              </select>
            )}
          </TaskCard>
          <TaskCard icon={<BarsIcon />} label={copy.fields.difficulty} required htmlFor="task-difficulty">
            <select id="task-difficulty" className="select" name="difficulty" required defaultValue="">
              <option value="" disabled>{copy.chooseDifficulty}</option>
              {DIFFICULTIES.map((value) => <option key={value} value={value}>{messages.monitor.difficulties[value]}</option>)}
            </select>
          </TaskCard>
        </div>

        <ParticipantPicker messages={messages} choices={participants} chosen={chosen} onChange={setChosen} carWash={carWash} onCarWashChange={setCarWash} disabled={busy} />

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

        <div className="field">
          <span className="field-label task-label" id="work-performed-label">{copy.fields.workPerformed} <span className="required">*</span></span>
          <DescriptionComposer messages={messages} labelId="work-performed-label" disabled={busy} onVoiceChange={setVoice} />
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
 * Multi-select of the other Workers of the same branch: chosen names as
 * removable chips, a dropdown of checkboxes (overlaid, so nothing below
 * moves) and a count pill. The dropdown ends with "Car wash", which opens a
 * name field: car-wash staff have no accounts and are recorded by name.
 * Chosen ids are sent as hidden `participantIds` fields and names as
 * `carWashNames`; the server checks every id against the Worker accounts of
 * the caller's branch.
 */
function ParticipantPicker({ messages, choices, chosen, onChange, carWash, onCarWashChange, disabled }: Readonly<{ messages: Messages; choices: ParticipantChoice[] | null; chosen: string[]; onChange: (ids: string[]) => void; carWash: string[]; onCarWashChange: (names: string[]) => void; disabled?: boolean }>) {
  const copy = messages.monitor.work;
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [addingCarWash, setAddingCarWash] = useState(false);
  const [carWashName, setCarWashName] = useState("");
  const carWashInput = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const names = new Map((choices ?? []).map((person) => [person.id, person.name]));

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); } };
    document.addEventListener("pointerdown", outside);
    root.current?.addEventListener("keydown", escape);
    const node = root.current;
    return () => { document.removeEventListener("pointerdown", outside); node?.removeEventListener("keydown", escape); };
  }, [open]);

  // The list always offers "Car wash", even without other Workers in the branch.
  const canOpen = !disabled && choices !== null;
  const carWashFull = carWash.length >= MAX_CAR_WASH_NAMES;
  const pendingName = normalizeCarWashName(carWashName);

  function startCarWash() {
    setOpen(false);
    setAddingCarWash(true);
    requestAnimationFrame(() => carWashInput.current?.focus());
  }

  function addCarWash() {
    if (pendingName.length < 2 || carWashFull) return;
    if (!carWash.includes(pendingName)) onCarWashChange([...carWash, pendingName]);
    setCarWashName("");
    carWashInput.current?.focus();
  }

  /** A click anywhere on the box (not on a chip's ×) opens or closes the list; the arrow button stays the keyboard control. */
  function clickBox(event: MouseEvent<HTMLElement>) {
    if (!canOpen || (event.target as HTMLElement).closest("button")) return;
    setOpen((value) => !value);
  }

  function toggle(id: string, on: boolean) {
    onChange(on ? (chosen.length < MAX_PARTICIPANTS && !chosen.includes(id) ? [...chosen, id] : chosen) : chosen.filter((value) => value !== id));
  }

  return (
    <div className="task-card task-card-wide" ref={root}>
      <span className="task-card-label" id={`${listId}-label`} onClick={clickBox}>
        <span className="task-card-icon" aria-hidden="true"><PeopleIcon /></span>
        {copy.fields.participants}
      </span>
      <div className="task-participants-row">
        <div className="task-combo">
          {/* Mouse/touch shortcut only; keyboard users use the arrow button inside. */}
          <div className={`task-combo-box${canOpen ? " is-clickable" : ""}`} onClick={clickBox}>
            {chosen.length === 0 && carWash.length === 0 ? <span className="task-combo-placeholder">{choices && choices.length > 0 ? copy.participantsPlaceholder : copy.fields.noParticipants}</span> : null}
            {chosen.map((id) => (
              <span key={id} className="task-chip">
                <input type="hidden" name="participantIds" value={id} />
                {names.get(id) ?? "—"}
                <button type="button" onClick={() => toggle(id, false)} disabled={disabled} aria-label={fill(copy.removeParticipant, { name: names.get(id) ?? "" })}><CloseIcon size={14} /></button>
              </span>
            ))}
            {carWash.map((name) => (
              <span key={`car-wash-${name}`} className="task-chip">
                <input type="hidden" name="carWashNames" value={name} />
                {fill(copy.carWashChip, { name })}
                <button type="button" onClick={() => onCarWashChange(carWash.filter((value) => value !== name))} disabled={disabled} aria-label={fill(copy.removeParticipant, { name })}><CloseIcon size={14} /></button>
              </span>
            ))}
            <button
              type="button"
              className="task-combo-toggle"
              aria-haspopup="true"
              aria-expanded={open}
              aria-controls={listId}
              aria-labelledby={`${listId}-label`}
              onClick={() => setOpen((value) => !value)}
              disabled={!canOpen}
            >
              <ChevronIcon />
            </button>
          </div>
          {open ? (
            <div className="task-combo-list" id={listId} role="group" aria-labelledby={`${listId}-label`}>
              {(choices ?? []).map((person) => {
                const selected = chosen.includes(person.id);
                return (
                  <label key={person.id} className="task-combo-option">
                    <input type="checkbox" checked={selected} disabled={!selected && chosen.length >= MAX_PARTICIPANTS} onChange={(event) => toggle(person.id, event.currentTarget.checked)} />
                    <span>{person.name}</span>
                  </label>
                );
              })}
              <button type="button" className="task-combo-option task-combo-action" onClick={startCarWash} disabled={carWashFull}>
                <span aria-hidden="true">＋</span>
                <span>{copy.addCarWash}</span>
              </button>
            </div>
          ) : null}
        </div>
        <span className="task-pill"><PeopleIcon size={18} /> {fill(copy.participantPill, { count: chosen.length + carWash.length })}</span>
      </div>
      {addingCarWash ? (
        <div className="task-car-wash-row">
          <label className="field">
            <span className="field-label">{copy.carWashNameLabel}</span>
            <input
              ref={carWashInput}
              className="input"
              type="text"
              value={carWashName}
              maxLength={CAR_WASH_NAME_MAX}
              placeholder={copy.carWashNamePlaceholder}
              disabled={disabled || carWashFull}
              onChange={(event) => setCarWashName(event.currentTarget.value)}
              // Enter adds the name instead of submitting the form.
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addCarWash(); } }}
            />
          </label>
          <button type="button" className="btn primary" onClick={addCarWash} disabled={disabled || carWashFull || pendingName.length < 2}>{copy.carWashAdd}</button>
          <button type="button" className="btn" onClick={() => { setAddingCarWash(false); setCarWashName(""); }} disabled={disabled}>{copy.carWashDone}</button>
        </div>
      ) : null}
    </div>
  );
}
