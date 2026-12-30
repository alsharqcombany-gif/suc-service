"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type FormEvent, type InvalidEvent } from "react";
import { createMaintenanceCard, updateMaintenanceCard } from "@/features/maintenance/actions";
import { PRIORITIES, TRANSPORT_OPTIONS, type FaultType, type FaultTypeNames, type Priority, type Transport } from "@/features/maintenance/model";
import { faultTypeLabel, type FaultCategory } from "@/features/maintenance/fault-types";
import type { Locale } from "@/i18n/config";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import { compressImage } from "@/components/media/compress-image";
import type { CardVehicleChoice, CenterOption } from "@/features/maintenance/server";
import { plateKey } from "@/features/vehicles/plate";
import { NEW_VEHICLE } from "@/features/work/model";
import type { NewOp } from "@/features/offline/client/db";
import type { FleetMessages } from "@/i18n/types";
import { TaskPhotoField } from "@/components/worker/task-photos";
import type { Messages } from "@/i18n/types";
import { fill, toDateInput, toLocalInput } from "./format";
import { FleetModal, ModalActions, ModalTabPanel, ModalTabs } from "./modal";
import { PlateInput } from "./plate-input";
import { AddCarTile, Tile } from "@/components/worker/start-task-steps";
import { CarPicture, CloseIcon } from "@/components/worker/task-icons";
import { TileField } from "./tile-field";
import { AllPicture, faultPicture, NonePicture, PriorityPicture, transportPicture } from "./tile-icons";
import { WorkshopPicture } from "./trip-pictures";
import { CancelIcon, CarIcon, ClockIcon, EditIcon, NextIcon, PlusIcon, SaveIcon, WrenchIcon } from "./modal-icons";
import { useContentText } from "@/components/i18n/content-text";
import { useOffline } from "@/components/offline/offline-provider";
import { FormDraft } from "@/components/offline/form-draft";
import { useCardRecord, useRecord, type Sent } from "@/components/offline/use-local";

const MAX_PHOTOS = 6;
const TABS = ["info", "fault", "estimates"] as const;
type Tab = (typeof TABS)[number];

export type EditableCard = Readonly<{
  id: string;
  updatedAt: string;
  plate: string;
  branchName: string;
  description: string | null;
  faultType: FaultType;
  faultTypeNames?: FaultTypeNames | null;
  priority: Priority;
  centerId: string | null;
  transportBy: Transport | null;
  expectedDurationHours: number | null;
  estimatedCost: number | null;
  actualCost: number | null;
  workshopEntryAt: string | null;
  followUpAfterHours: number | null;
  dueAt: string | null;
  technicians: readonly string[];
  notes: string | null;
}>;

type Props = Readonly<{
  open: boolean;
  onClose: () => void;
  /** Called after a successful save with a confirmation message and the card id. */
  onSaved: (message: string, /** null: opened on this device only, for now. */ cardId: string | null) => void;
  copy: FleetMessages;
  /** For the shared photo dropzone's own labels. */
  messages: Messages;
  /** Vehicles a new card may be opened for; not needed to edit a card. */
  vehicles?: readonly CardVehicleChoice[];
  centers: readonly CenterOption[];
  /** Fault categories (Admin Settings); hidden ones are offered only as the card's current category. */
  faultTypes: readonly FaultCategory[];
  locale: Locale;
  card?: EditableCard;
  /** A new card opened from a Worker's fault report (2026-12-22): its vehicle and reason, editable. */
  prefill?: Readonly<{ plate: string | null; description: string; /** Chosen at first, when it is offered: periodic service (2026-12-29). */ faultType?: FaultType }>;
}>;

/** Uploads photos to a card through the existing maintenance-photos API; returns how many failed. */
async function uploadPhotos(cardId: string, files: readonly File[]): Promise<number> {
  let failed = 0;
  for (const file of files) {
    const form = new FormData();
    form.set("cardId", cardId);
    form.set("photo", file, file.name);
    try {
      const response = await fetch("/api/maintenance-photos", { method: "POST", body: form, credentials: "same-origin" });
      if (!response.ok) failed += 1;
    } catch {
      failed += 1;
    }
  }
  return failed;
}

export function CardFormDialog({ open, onClose, onSaved, copy, messages, vehicles = [], centers, faultTypes, locale, card, prefill }: Props) {
  const tx = useContentText();
  const form = copy.cardForm;
  const editing = card !== undefined;
  const offline = useOffline();
  const recordChange = useCardRecord();
  // A card opened from a fault report is linked to it at once, which needs the server.
  const recorder = useRecord();
  const record = prefill ? null : recorder;
  // Categories offered: visible ones, plus the card's own (even if hidden since, or missing from the list).
  const categories = faultTypes.filter((category) => !category.hidden || category.key === card?.faultType);
  const choices: Pick<FaultCategory, "key" | "names">[] = card && !categories.some((category) => category.key === card.faultType)
    ? [{ key: card.faultType, names: card.faultTypeNames ?? null }, ...categories]
    : categories;
  const [faultType, setFaultType] = useState<FaultType>(card?.faultType ?? (categories.find((category) => category.key === (prefill?.faultType ?? "damage")) ?? categories[0])?.key ?? "");
  const category = faultTypes.find((item) => item.key === faultType);
  const [days, setDays] = useState(String(category?.defaultDays ?? ""));
  // Hours are offered only when the category's minimum is in hours (2026-12-17).
  const [unit, setUnit] = useState<"days" | "hours">("days");
  const hoursAllowed = category?.minHours != null;

  function chooseFault(key: FaultType) {
    setFaultType(key);
    const next = faultTypes.find((item) => item.key === key);
    if (next) setDays(String(next.defaultDays));
    setUnit("days");
  }

  function chooseUnit(next: "days" | "hours") {
    setUnit(next);
    if (category) setDays(String(next === "hours" ? category.defaultDays * 24 : category.defaultDays));
  }
  // A registered plate, "" (none chosen) or NEW_VEHICLE (its plate typed in place). A report's vehicle comes chosen.
  const [picked, setVehicle] = useState(() => (prefill?.plate ? vehicles.find((item) => plateKey(item.plate) === plateKey(prefill.plate ?? ""))?.plate ?? NEW_VEHICLE : ""));
  /** No vehicle to press: the plate is typed from the start, with nothing to go back to (user request 2026-12-30). */
  const noVehicles = !card && vehicles.length === 0;
  const vehicle = noVehicles ? NEW_VEHICLE : picked;
  const [newPlate, setNewPlate] = useState(prefill?.plate ?? "");
  const [transportBy, setTransportBy] = useState<Transport | "">(card?.transportBy ?? "");
  const [priority, setPriority] = useState<Priority>(card?.priority ?? "medium");
  const [kind, setKind] = useState<"" | "internal" | "external">("");
  const [centerId, setCenterId] = useState(card?.centerId ?? "");
  const [technicians, setTechnicians] = useState((card?.technicians ?? []).join("\n"));
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [tab, setTab] = useState<Tab>("info");
  // A new card opens its tabs in order; an existing card can jump to any tab.
  const [reached, setReached] = useState(editing ? TABS.length - 1 : 0);
  const formRef = useRef<HTMLFormElement>(null);
  const revealing = useRef(false);
  const tabIndex = TABS.indexOf(tab);
  const lastTab = tabIndex === TABS.length - 1;

  // A card keeps showing a workshop that was deactivated after it was chosen.
  const currentCenter = card?.centerId && !centers.some((center) => center.id === card.centerId)
    ? [{ id: card.centerId, name: "—", kind: "external" as const, technicians: [], branchId: null }]
    : [];
  const centerChoices = [...currentCenter, ...centers].filter((center) => !kind || center.kind === kind || center.id === centerId);
  const selected = centers.find((center) => center.id === centerId);
  const internal = selected?.kind === "internal";
  const vehicleAt = vehicles.findIndex((item) => item.plate === vehicle);

  function chooseCenter(value: string) {
    setCenterId(value);
    const center = centers.find((option) => option.id === value);
    if (center?.kind === "internal" && technicians.trim() === "" && center.technicians.length > 0) setTechnicians(center.technicians.join("\n"));
  }

  // Local previews of the chosen photos; released when the selection changes or the dialog closes.
  const previews = useMemo(() => files.map((file) => URL.createObjectURL(file)), [files]);
  useEffect(() => () => previews.forEach((url) => URL.revokeObjectURL(url)), [previews]);

  /** Adds photos to the selection (the dropzone keeps it within MAX_PHOTOS); photos over the size limit are skipped. */
  /** Compresses on the device first (global image rule), so previews and uploads are the stored JPEGs. */
  async function addPhotos(chosen: File[]) {
    const compressed = await Promise.all(chosen.map((file) => compressImage(file).catch(() => null)));
    const readable = compressed.filter((file): file is File => file !== null);
    const fitting = readable.filter((file) => file.size <= PHOTO_MAX_BYTES);
    setFiles((current) => [...current, ...fitting].slice(0, MAX_PHOTOS));
    setError(readable.length < chosen.length ? copy.detail.photoErrors.invalidFile : fitting.length < readable.length ? copy.detail.photoErrors.tooLarge : null);
  }

  // An edit started on an older version of the card is not put over a newer one.
  const draft = card ? `card.update:${card.id}:${card.updatedAt}` as const : "card.create" as const;
  const state = { faultType, days, unit, vehicle: picked, newPlate, kind, centerId, technicians, transportBy, priority, reached, photos: files };
  function restore(kept: typeof state) {
    setFaultType(kept.faultType);
    setDays(kept.days);
    setUnit(kept.unit);
    setVehicle(kept.vehicle === NEW_VEHICLE || vehicles.some((item) => item.plate === kept.vehicle) ? kept.vehicle : "");
    setNewPlate(kept.newPlate);
    setKind(kept.kind);
    setCenterId(kept.centerId);
    setTechnicians(kept.technicians);
    setTransportBy(kept.transportBy);
    setPriority(kept.priority);
    setReached(kept.reached);
    setFiles(kept.photos);
  }

  function close() {
    if (pending) return;
    setError(null);
    onClose();
  }

  function showTab(next: Tab) {
    setError(null);
    setTab(next);
    // From its top: "Continue" is pressed at the end of the tab before.
    formRef.current?.closest("dialog")?.scrollTo({ top: 0 });
  }

  /** The browser checks typed fields only; the vehicle and the fault category are pressed. `upTo`: the tab being left. */
  function choiceMissing(upTo: Tab): boolean {
    const missing = !editing && vehicle === "" ? { tab: "info", id: "card-vehicle", message: messages.monitor.work.errors.vehicleRequired } as const
      : upTo !== "info" && faultType === "" ? { tab: "fault", id: "card-fault", message: choices.length === 0 ? form.noFaultTypes : copy.cardErrors.fault_type } as const : null;
    if (!missing) return false;
    setTab(missing.tab);
    setError(missing.message);
    requestAnimationFrame(() => document.getElementById(missing.id)?.focus());
    return true;
  }

  function chooseVehicle(value: string) {
    setVehicle(value);
    setError(null);
  }

  /** Checks the fields of the open tab, then opens the next one. */
  function continueToNext() {
    if (choiceMissing(tab)) return;
    const panel = formRef.current?.querySelector<HTMLElement>(`[data-tab="${tab}"]`);
    const fields = Array.from(panel?.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea") ?? []);
    const invalid = fields.find((field) => !field.checkValidity());
    if (invalid) {
      invalid.reportValidity();
      return;
    }
    const next = Math.min(tabIndex + 1, TABS.length - 1);
    setReached((current) => Math.max(current, next));
    showTab(TABS[next]);
  }

  /** On submit, the browser reports the first invalid field; if it sits in a hidden tab, open that tab first. */
  function revealInvalid(event: InvalidEvent<HTMLFormElement>) {
    if (revealing.current) return;
    revealing.current = true;
    const field = event.target as unknown as HTMLInputElement;
    const panel = field.closest<HTMLElement>("[data-tab]");
    requestAnimationFrame(() => {
      revealing.current = false;
      if (panel?.hidden) field.reportValidity();
    });
    if (panel?.hidden) showTab(panel.dataset.tab as Tab);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (choiceMissing("estimates")) return;
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    const values = { ...data, faultType, centerId, technicians, ...(editing ? {} : { faultDays: days, faultUnit: hoursAllowed ? unit : "days" }) };
    startTransition(async () => {
      const refused = (sent: Extract<Sent, { ok: false }>) => setError(sent.message ?? copy.cardErrors[(sent.error in copy.cardErrors ? sent.error : "failed") as keyof typeof copy.cardErrors]);
      if (editing && recordChange && offline) {
        const sent = await recordChange(card, "card.update", { input: values }, undefined, { draft });
        if (!sent.ok) return refused(sent);
        setError(null);
        return onSaved(sent.saved ? offline.copy.saved.toast : copy.common.updatedToast, card.id);
      }
      if (!editing && record && offline) {
        const id = crypto.randomUUID();
        const plate = String(data.plate ?? "");
        const sent = await record([
          { id, kind: "card.create", payload: values, label: plate },
          ...files.map((file): NewOp => ({ kind: "card.photo", payload: { cardOp: id }, files: [{ field: "photo", blob: file, name: "photo.jpg" }], label: plate, needs: [id] })),
        ], { draft });
        if (!sent.ok) return refused(sent);
        setError(null);
        setFiles([]);
        return onSaved(sent.saved ? offline.copy.saved.toast : form.created, typeof sent.result.id === "string" ? sent.result.id : null);
      }
      if (editing) {
        const result = await updateMaintenanceCard(card.id, { ...values, updatedAt: card.updatedAt }).catch(() => ({ ok: false as const, error: "failed" as const }));
        if (!result.ok) return setError(copy.cardErrors[result.error]);
        setError(null);
        onSaved(copy.common.updatedToast, card.id);
        return;
      }
      const result = await createMaintenanceCard(values).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(copy.cardErrors[result.error]);
      const failed = files.length ? await uploadPhotos(result.value, files) : 0;
      setError(null);
      setFiles([]);
      onSaved(failed ? fill(form.photosFailed, { count: failed }) : form.created, result.value);
    });
  }

  return (
    <FleetModal
      open={open}
      onClose={close}
      titleId="fleet-card-form-title"
      title={editing ? form.editTitle : form.createTitle}
      description={editing ? form.editDescription : form.createDescription}
      wide
      busy={pending}
      icon={editing ? <EditIcon /> : <WrenchIcon />}
    >
      <form ref={formRef} className="fleet-form card-form" onSubmit={submit} onInvalidCapture={revealInvalid} aria-busy={pending || undefined}>
        {prefill ? null : <FormDraft name={draft} state={state} restore={restore} />}
        <div>
          <ModalTabs
            idPrefix="fleet-card"
            label={editing ? form.editTitle : form.createTitle}
            tabs={[
              { id: "info", label: form.infoSection, icon: <CarIcon /> },
              { id: "fault", label: form.faultTab, icon: <WrenchIcon />, disabled: reached < 1 },
              { id: "estimates", label: form.estimatesSection, icon: <ClockIcon />, disabled: reached < 2 },
            ]}
            active={tab}
            onSelect={showTab}
          />

          <ModalTabPanel idPrefix="fleet-card" tab="info" active={tab === "info"}>
            {editing ? (
              <div className="form-row">
                <div className="field"><span className="field-label">{form.plate}</span><strong className="fleet-static">{card.plate}</strong></div>
                <div className="field"><span className="field-label">{form.branch}</span><strong className="fleet-static">{tx(card.branchName)}</strong></div>
              </div>
            ) : (
              /* A vehicle of the Supervisor's own branch, or a new one (user request 2026-12-27). The server sets the branch from the account. */
              <TileField id="card-vehicle" label={form.plate} required messages={messages} chosenAt={vehicleAt < 0 ? -1 : vehicleAt + 1}
                tiles={[
                  <AddCarTile key="add" name={form.addVehicle} onPress={() => chooseVehicle(NEW_VEHICLE)} />,
                  ...vehicles.map((item) => (
                    <Tile key={item.id} picture={<CarPicture />} name={item.plate} note={item.hasOpenCard ? form.hasOpenCard : null} disabled={item.hasOpenCard} chosen={item.plate === vehicle} onPress={() => chooseVehicle(item.plate)} />
                  )),
                ]}
                over={vehicle === NEW_VEHICLE ? (
                  <div className="task-new-vehicle">
                    <PlateInput id="card-plate" name="plate" label={form.plate} copy={messages.fleet.plateInput} describedBy="card-plate-hint" defaultValue={newPlate} onChange={(value) => { setNewPlate(value); setVehicle(NEW_VEHICLE); }} autoFocus={picked === NEW_VEHICLE && !newPlate} />
                    {noVehicles ? null : <button type="button" className="task-new-vehicle-back" onClick={() => chooseVehicle("")} aria-label={form.backToVehicles} title={form.backToVehicles}><CloseIcon size={16} /></button>}
                  </div>
                ) : null}>
                {vehicle === NEW_VEHICLE ? <span className="hint" id="card-plate-hint">{form.plateHint}</span> : <input type="hidden" name="plate" value={vehicle} />}
              </TileField>
            )}
            <label className="field">
              <span className="field-label">{form.description} <span className="required">*</span></span>
              <textarea className="textarea" name="description" required minLength={2} maxLength={4000} rows={3} placeholder={form.descriptionPlaceholder} defaultValue={card?.description ?? prefill?.description ?? ""} />
            </label>
            {!editing ? (
              <TaskPhotoField
                messages={messages}
                title={form.photos}
                min={0}
                max={MAX_PHOTOS}
                count={files.length}
                previews={previews}
                hint={form.photosNote}
                busyLabel={null}
                disabled={pending}
                onFiles={(chosen) => void addPhotos(chosen)}
                onRemove={(index) => setFiles((current) => current.filter((_, at) => at !== index))}
              />
            ) : null}
          </ModalTabPanel>

          <ModalTabPanel idPrefix="fleet-card" tab="fault" active={tab === "fault"}>
            <TileField id="card-fault" label={form.faultSection} required empty={form.noFaultTypes} messages={messages} chosenAt={choices.findIndex((choice) => choice.key === faultType)}
              tiles={choices.map((choice) => (
                <Tile key={choice.key} picture={faultPicture(choice.key)} name={tx(faultTypeLabel(choice.key, choice.names, locale, copy.faultTypes))} chosen={choice.key === faultType} onPress={() => chooseFault(choice.key)} />
              ))} />
              {/* Fault categories (2026-12-13): a new card's expected completion date comes from the category's days. */}
              {!editing && category ? (
                category.supervisorChooses ? (
                  <div className="field">
                    <label className="field-label" htmlFor="fleet-card-days">{form.faultDays} <span className="required">*</span></label>
                    <span className={hoursAllowed ? "fault-min-duration" : undefined}>
                      <input
                        id="fleet-card-days"
                        className="input"
                        type="number"
                        inputMode="numeric"
                        required
                        min={hoursAllowed && unit === "hours" ? category.minHours ?? 1 : category.minDays}
                        max={hoursAllowed && unit === "hours" ? category.maxDays * 24 : category.maxDays}
                        step={1}
                        value={days}
                        onChange={(event) => setDays(event.currentTarget.value)}
                        aria-describedby="fleet-card-days-hint"
                      />
                      {hoursAllowed ? (
                        <select className="select" value={unit} onChange={(event) => chooseUnit(event.currentTarget.value as "days" | "hours")} aria-label={form.faultUnit}>
                          <option value="days">{form.faultUnitDays}</option>
                          <option value="hours">{form.faultUnitHours}</option>
                        </select>
                      ) : null}
                    </span>
                    <span className="hint" id="fleet-card-days-hint">
                      {hoursAllowed && unit === "hours"
                        ? fill(form.faultHoursRange, { min: category.minHours ?? 1, max: category.maxDays * 24, days: category.maxDays })
                        : fill(form.faultDaysRange, { min: category.minDays, max: category.maxDays })}
                    </span>
                  </div>
                ) : (
                  <div className="field">
                    <span className="field-label">{form.faultDays}</span>
                    <strong className="fleet-static">{fill(form.faultDaysFixed, { days: category.defaultDays })}</strong>
                  </div>
                )
              ) : null}
            <TileField id="card-kind" label={form.workshopKind} messages={messages}
              tiles={[
                <Tile key="all" picture={<AllPicture />} name={form.anyKind} chosen={kind === ""} onPress={() => setKind("")} />,
                ...(["internal", "external"] as const).map((value) => (
                  <Tile key={value} picture={<WorkshopPicture internal={value === "internal"} />} name={copy.workshopKinds[value]} chosen={kind === value} onPress={() => setKind(value)} />
                )),
              ]} />
            <TileField id="card-workshop" label={form.workshop} messages={messages} chosenAt={centerId === "" ? 0 : centerChoices.findIndex((center) => center.id === centerId) + 1}
              tiles={[
                <Tile key="none" picture={<NonePicture />} name={form.noWorkshop} chosen={centerId === ""} onPress={() => chooseCenter("")} />,
                ...centerChoices.map((center) => (
                  <Tile key={center.id} picture={<WorkshopPicture internal={center.kind === "internal"} />} name={tx(center.name)} note={copy.workshopKinds[center.kind]} chosen={center.id === centerId} onPress={() => chooseCenter(center.id)} />
                )),
              ]} />
            <label className="field">
              <span className="field-label">{form.technicians}{internal ? <span className="required"> *</span> : null}</span>
              <textarea className="textarea" rows={3} value={technicians} onChange={(event) => setTechnicians(event.currentTarget.value)} required={internal} placeholder={form.techniciansPlaceholder} aria-describedby="fleet-card-technicians-hint" />
              <span className="hint" id="fleet-card-technicians-hint">{internal ? form.techniciansHintInternal : form.techniciansHintExternal}</span>
            </label>
          </ModalTabPanel>

          <ModalTabPanel idPrefix="fleet-card" tab="estimates" active={tab === "estimates"}>
            <TileField id="card-transport" label={form.transport} messages={messages}
              tiles={[
                <Tile key="none" picture={<NonePicture />} name={form.noTransport} chosen={transportBy === ""} onPress={() => setTransportBy("")} />,
                ...TRANSPORT_OPTIONS.map((value) => <Tile key={value} picture={transportPicture(value)} name={copy.transport[value]} chosen={transportBy === value} onPress={() => setTransportBy(value)} />),
              ]}>
              <input type="hidden" name="transportBy" value={transportBy} />
            </TileField>
            <TileField id="card-priority" label={form.priority} messages={messages}
              tiles={PRIORITIES.map((value) => <Tile key={value} picture={<PriorityPicture priority={value} />} name={copy.priorities[value]} chosen={priority === value} onPress={() => setPriority(value)} />)}>
              <input type="hidden" name="priority" value={priority} />
            </TileField>
            <div className="form-row">
              <label className="field">
                <span className="field-label">{form.duration}</span>
                <input className="input" name="expectedDurationHours" type="number" min={0.5} max={10000} step={0.5} inputMode="decimal" defaultValue={card?.expectedDurationHours ?? ""} />
              </label>
              <label className="field">
                <span className="field-label">{form.cost}</span>
                <input className="input" name="estimatedCost" type="number" min={0} step={0.01} inputMode="decimal" defaultValue={card?.estimatedCost ?? ""} />
              </label>
              {editing ? (
                <label className="field">
                  <span className="field-label">{form.actualCost}</span>
                  <input className="input" name="actualCost" type="number" min={0} step={0.01} inputMode="decimal" defaultValue={card?.actualCost ?? ""} />
                </label>
              ) : null}
              <label className="field">
                <span className="field-label">{form.entry}</span>
                <input className="input" name="workshopEntryAt" type="datetime-local" defaultValue={toLocalInput(card?.workshopEntryAt ?? null)} />
              </label>
              <label className="field">
                <span className="field-label">{form.followUp}</span>
                <input className="input" name="followUpAfterHours" type="number" min={1} max={720} step={1} placeholder={form.followUpPlaceholder} defaultValue={card?.followUpAfterHours ?? ""} />
              </label>
              {/* A new card's date comes from its fault category (tab 2); an existing card without one can still set it once. */}
              {editing ? (
                <label className="field">
                  <span className="field-label">{form.due}</span>
                  {/* Delay monitoring (2026-12-13): once set, the date moves only through an approved extension. */}
                  <input className="input" name="dueAt" type="date" defaultValue={toDateInput(card?.dueAt ?? null)} disabled={Boolean(card?.dueAt)} aria-describedby={card?.dueAt ? "fleet-due-locked" : undefined} />
                  {card?.dueAt ? <small className="hint" id="fleet-due-locked">{form.dueLocked}</small> : null}
                </label>
              ) : null}
            </div>
            <label className="field">
              <span className="field-label">{form.notes}</span>
              <textarea className="textarea" name="notes" rows={2} maxLength={2000} defaultValue={card?.notes ?? ""} />
            </label>
            <p className="hint fleet-hint">{form.timesNote}</p>
          </ModalTabPanel>
        </div>

        {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        <ModalActions>
          {/* Distinct keys: otherwise React reuses the Continue button as Submit, and the click that
              opened the last tab also submits the form (created the card before tab 3 was filled). */}
          {editing || lastTab ? (
            <button key="submit" className="btn primary" type="submit" disabled={pending} aria-busy={pending || undefined}>{editing ? <SaveIcon /> : <PlusIcon />}{pending ? copy.common.saving : editing ? form.update : form.create}</button>
          ) : (
            <button key="continue" className="btn primary" type="button" onClick={continueToNext}><NextIcon />{form.continue}</button>
          )}
          <button className="btn secondary" type="button" onClick={close} disabled={pending}><CancelIcon />{copy.common.cancel}</button>
        </ModalActions>
      </form>
    </FleetModal>
  );
}
