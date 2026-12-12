"use client";

import Link from "next/link";
import { useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { addCardTask, completeCardTask, saveCardInspection } from "@/features/maintenance/actions";
import { cardCode, isPastDue, nextFollowUpAt, stageProgress } from "@/features/maintenance/model";
import type { BranchOption, CardDetail, CenterOption } from "@/features/maintenance/server";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { CardFormDialog } from "./card-form-dialog";
import { fill, formatters } from "./format";
import { StageForm } from "./stage-form";
import { useToast } from "./toast";
import { PRIORITY_TONE, STAGE_TONE } from "./tones";
import { fleetPaths, SUPERVISOR_VIEW, type FleetView } from "./view";
import { BackIcon } from "@/components/fleet/modal-icons";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  card: CardDetail;
  branches: readonly BranchOption[];
  centers: readonly CenterOption[];
  generatedAt: string;
  canUploadPhotos: boolean;
  /** Read-only monitoring (Follow-up) hides every edit control. Defaults to the Supervisor view. */
  view?: FleetView;
  /** Extra heading actions (Follow-up: bookmark). */
  actions?: ReactNode;
  /** Shown under the heading (Follow-up: "Request update" and the escalation status). */
  notice?: ReactNode;
}>;

type PhotoError = keyof Messages["fleet"]["detail"]["photoErrors"];

export function CardDetailView({ locale, messages, card, branches, centers, generatedAt, canUploadPhotos, view = SUPERVISOR_VIEW, actions, notice }: Props) {
  const copy = messages.fleet;
  const text = copy.detail;
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const now = Date.parse(generatedAt);
  const open = card.stage !== "closed";
  const editable = open && !view.readOnly;
  const paths = fleetPaths(locale, view);
  const [editOpen, setEditOpen] = useState(false);
  const [editKey, setEditKey] = useState(0);
  const [inspectionError, setInspectionError] = useState<string | null>(null);
  const [taskError, setTaskError] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [inspectionPending, startInspection] = useTransition();
  const [taskPending, startTask] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const code = cardCode(card.number);
  const followUp = nextFollowUpAt(card);
  const actualHours = card.closedAt ? (Date.parse(card.closedAt) - Date.parse(card.workshopEntryAt ?? card.openedAt)) / 3_600_000 : null;

  function done(message: string) {
    toast.show(message);
    router.refresh();
  }

  function saveInspection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    startInspection(async () => {
      const result = await saveCardInspection(card.id, { ...data, updatedAt: card.updatedAt });
      if (!result.ok) return setInspectionError(copy.cardErrors[result.error]);
      setInspectionError(null);
      done(text.inspectionSaved);
    });
  }

  function addTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const title = new FormData(formElement).get("title");
    startTask(async () => {
      const result = await addCardTask(card.id, title);
      if (!result.ok) return setTaskError(copy.cardErrors[result.error]);
      setTaskError(null);
      formElement.reset();
      done(copy.common.updatedToast);
    });
  }

  function completeTask(taskId: string) {
    startTask(async () => {
      const result = await completeCardTask(card.id, taskId);
      if (!result.ok) return setTaskError(copy.cardErrors[result.error]);
      setTaskError(null);
      done(copy.common.updatedToast);
    });
  }

  async function uploadPhoto(file: File | undefined) {
    if (!file) return;
    if (file.size > PHOTO_MAX_BYTES) return setPhotoError(text.photoErrors.tooLarge);
    setUploading(true);
    setPhotoError(null);
    const form = new FormData();
    form.set("cardId", card.id);
    form.set("photo", file, file.name);
    try {
      const response = await fetch("/api/maintenance-photos", { method: "POST", body: form, credentials: "same-origin" });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        const key = (body.error && body.error in text.photoErrors ? body.error : "failed") as PhotoError;
        setPhotoError(text.photoErrors[key]);
      } else {
        done(text.photoUploaded);
      }
    } catch {
      setPhotoError(text.photoErrors.failed);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  const info: [string, string][] = [
    [text.info.faultType, copy.faultTypes[card.faultType]],
    [text.info.workshop, card.centerName ? `${card.centerName} ${card.centerKind ? fill(text.workshopKindSuffix, { kind: copy.workshopKinds[card.centerKind] }) : ""}` : "—"],
    [text.info.branch, card.branchName],
    [text.info.vehicleStatus, card.vehicleStatus && card.vehicleStatus in copy.vehicleStatuses ? copy.vehicleStatuses[card.vehicleStatus as keyof typeof copy.vehicleStatuses] : "—"],
    [text.info.transport, card.transportBy ? copy.transport[card.transportBy] : "—"],
    [text.info.duration, card.expectedDurationHours !== null ? fill(copy.common.hoursValue, { value: format.number(card.expectedDurationHours) }) : "—"],
    ...(view.showMoney ? [[text.info.cost, format.money(card.estimatedCost)] as [string, string]] : []),
    [text.info.entry, format.dateTime(card.workshopEntryAt)],
    [text.info.due, format.date(card.dueAt)],
    [text.info.followUp, followUp ? format.dateTime(followUp) : "—"],
    [text.info.openedBy, card.openedBy],
    [text.info.openedAt, format.dateTime(card.openedAt)],
    ...(card.technicians.length ? [[text.info.technicians, card.technicians.join("، ")] as [string, string]] : []),
    ...(card.stage === "on_hold" && card.holdReason
      ? [[text.info.holdReason, card.holdReason === "other" && card.holdNote ? card.holdNote : copy.holdReasons[card.holdReason]] as [string, string]]
      : []),
    ...(card.closedBy ? [[text.info.closedBy, `${card.closedBy} · ${format.dateTime(card.closedAt)}`] as [string, string]] : []),
  ];

  return (
    <>
      <section className="page-heading fleet-detail-head" aria-labelledby="fleet-card-title">
        <div>
          <Link className="back-link" href={paths.cards}><BackIcon />{text.back}</Link>
          <small className="eyebrow">{copy.faultTypes[card.faultType]} · {code}</small>
          <h1 id="fleet-card-title">{paths.vehicle ? <Link href={paths.vehicle(card.vehicleId)}>{card.plate}</Link> : card.plate}</h1>
          <p>{[card.centerName, card.branchName].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="page-heading-actions">
          <span className={`status ${STAGE_TONE[card.stage]}`}>{copy.stages[card.stage]}</span>
          <span className={`status ${PRIORITY_TONE[card.priority]}`}>{copy.priorities[card.priority]}</span>
          {isPastDue(card, now) ? <span className="status tone-danger">{copy.cards.pastDue}</span> : null}
          {editable ? <button type="button" className="btn" onClick={() => { setEditKey((value) => value + 1); setEditOpen(true); }}>{text.edit}</button> : null}
          {actions}
        </div>
      </section>
      <div className="progress thin fleet-stage-progress" role="presentation"><i style={{ ["--value" as string]: `${Math.round(stageProgress(card.stage, card.holdResumeStage) * 100)}%` }} /></div>
      {notice}

      <div className="fleet-detail-layout">
        <div className="fleet-detail-main">
          <section className="panel">
            <header className="panel-head compact">
              <div className="panel-title">
                <h2>{text.infoTitle}</h2>
                <p>{fill(text.updatedBy, { time: format.ago(card.updatedAt, now), name: card.openedBy })}</p>
              </div>
            </header>
            <dl className="info-grid">
              {info.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
            <div className="fleet-panel-body">
              <div className="fleet-note-box">
                <b>{text.faultDescription}</b>
                <p>{card.description ?? card.title}</p>
              </div>
            </div>
          </section>

          <section className="panel">
            <header className="panel-head compact">
              <div className="panel-title"><h2>{text.photosTitle}</h2></div>
              {editable && canUploadPhotos ? (
                <button type="button" className="btn sm" disabled={uploading} aria-busy={uploading || undefined} onClick={() => fileRef.current?.click()}>
                  {uploading ? text.uploading : `▧ ${text.addPhoto}`}
                </button>
              ) : null}
            </header>
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(event) => void uploadPhoto(event.currentTarget.files?.[0])} />
            <div className="fleet-panel-body">
              {photoError ? <p className="notice tone-danger" role="alert">{photoError}</p> : null}
              {card.photos.length === 0 ? <p className="empty-state">{text.noPhotos}</p> : (
                <div className="fleet-photo-grid">
                  {card.photos.map((photo) => photo.url ? (
                    <a key={photo.id} href={photo.url} target="_blank" rel="noreferrer">
                      {/* Signed, short-lived Storage URLs; next/image optimization does not apply. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={photo.url} alt={fill(text.photoAlt, { time: format.dateTime(photo.createdAt) })} loading="lazy" />
                    </a>
                  ) : null)}
                </div>
              )}
            </div>
          </section>

          <section className="panel">
            <header className="panel-head compact">
              <div className="panel-title">
                <h2>{text.inspectionTitle}</h2>
                <p>{text.inspectionDescription}</p>
              </div>
              <span className={`status sm ${card.inspectionApproved ? "tone-success" : "tone-neutral"}`}>{card.inspectionApproved ? text.approved : text.notApproved}</span>
            </header>
            {card.inspection ? <p className="fleet-panel-meta">{fill(text.inspectionBy, { name: card.inspection.by, time: format.dateTime(card.inspection.at) })}</p> : null}
            <form key={card.updatedAt} className="form-stack" onSubmit={saveInspection} aria-busy={inspectionPending || undefined}>
              <fieldset disabled={!editable || inspectionPending} className="fleet-fieldset">
                <label className="field">
                  <span className="field-label">{text.inspectionResult} <span className="required">*</span></span>
                  <textarea className="textarea" name="result" rows={3} minLength={2} maxLength={2000} required defaultValue={card.inspection?.result ?? ""} placeholder={text.inspectionResultPlaceholder} />
                </label>
                <div className="form-row">
                  <label className="field">
                    <span className="field-label">{text.resolved}</span>
                    <select className="select" name="resolved" required defaultValue={card.inspection?.resolved === true ? "yes" : card.inspection?.resolved === false ? "no" : ""}>
                      <option value="" disabled>{text.choose}</option>
                      <option value="yes">{text.yes}</option>
                      <option value="no">{text.no}</option>
                    </select>
                  </label>
                  <label className="field">
                    <span className="field-label">{text.recurring}</span>
                    <select className="select" name="recurring" required defaultValue={card.inspection?.recurring === true ? "yes" : card.inspection?.recurring === false ? "no" : ""}>
                      <option value="" disabled>{text.choose}</option>
                      <option value="no">{text.no}</option>
                      <option value="yes">{text.yes}</option>
                    </select>
                  </label>
                </div>
                <label className="field">
                  <span className="field-label">{text.inspectionNotes}</span>
                  <textarea className="textarea" name="notes" rows={2} maxLength={2000} defaultValue={card.inspection?.notes ?? ""} />
                </label>
                {inspectionError ? <p className="notice tone-danger" role="alert">{inspectionError}</p> : null}
                {editable ? (
                  <div className="form-actions">
                    <button className="btn" type="submit" aria-busy={inspectionPending || undefined}>{inspectionPending ? copy.common.saving : text.saveInspection}</button>
                  </div>
                ) : null}
              </fieldset>
            </form>
          </section>

          <section className="panel">
            <header className="panel-head compact">
              <div className="panel-title">
                <h2>{text.tasksTitle}</h2>
                <p>{text.tasksDescription}</p>
              </div>
            </header>
            <div className="fleet-panel-body">
              {card.tasks.length === 0 ? <p className="empty-state">{text.noTasks}</p> : (
                <ul className="fleet-task-list">
                  {card.tasks.map((task) => (
                    <li key={task.id} className={task.completedAt ? "is-done" : undefined}>
                      <div>
                        <strong>{task.title}</strong>
                        {task.completedAt ? <small>{fill(text.taskDone, { time: format.dateTime(task.completedAt), name: task.completedBy ?? "—" })}</small> : null}
                      </div>
                      {!task.completedAt && editable ? (
                        <button type="button" className="btn sm" disabled={taskPending} onClick={() => completeTask(task.id)}>✓ {text.completeTask}</button>
                      ) : task.completedAt ? <span className="status sm tone-success">{text.completeTask}</span> : null}
                    </li>
                  ))}
                </ul>
              )}
              {editable ? (
                <form className="fleet-inline-form" onSubmit={addTask} aria-busy={taskPending || undefined}>
                  <label className="sr-only" htmlFor="fleet-task-title">{text.taskPlaceholder}</label>
                  <input id="fleet-task-title" className="input" name="title" required minLength={2} maxLength={200} placeholder={text.taskPlaceholder} disabled={taskPending} />
                  <button type="submit" className="btn" disabled={taskPending}>{text.addTask}</button>
                </form>
              ) : null}
              {taskError ? <p className="notice tone-danger" role="alert">{taskError}</p> : null}
            </div>
          </section>
        </div>

        <aside className="fleet-detail-side">
          <section className="panel">
            <header className="panel-head compact"><div className="panel-title"><h2>{text.statusTitle}</h2></div></header>
            <div className="fleet-panel-body">
              {view.readOnly
                ? <p><span className={`status ${STAGE_TONE[card.stage]}`}>{copy.stages[card.stage]}</span></p>
                : <StageForm key={card.updatedAt} card={card} copy={copy} onDone={done} />}
            </div>
          </section>

          {view.showMoney ? <section className="panel">
            <header className="panel-head compact"><div className="panel-title"><h2>{text.costTitle}</h2></div></header>
            <dl className="fleet-cost-list">
              <div><dt>{text.estimatedCost}</dt><dd>{format.money(card.estimatedCost)}</dd></div>
              <div><dt>{text.actualCost}</dt><dd>{format.money(card.actualCost)}</dd></div>
              <div><dt>{text.paid}</dt><dd>{format.money(card.paid)}</dd></div>
              <div><dt>{text.actualDuration}</dt><dd>{actualHours !== null && actualHours >= 0 ? fill(copy.common.hoursValue, { value: format.number(Math.round(actualHours * 10) / 10) }) : "—"}</dd></div>
            </dl>
          </section> : null}

          <section className="panel">
            <header className="panel-head compact">
              <div className="panel-title">
                <h2>{text.historyTitle}</h2>
                <p>{text.historyDescription}</p>
              </div>
            </header>
            <div className="timeline">
              {card.events.map((event) => (
                <div className="event" key={event.id}>
                  <div>
                    <strong>
                      {event.kind === "stage_changed" && event.fromStage && event.toStage
                        ? fill(text.events.stage_changed, { from: copy.stages[event.fromStage], to: copy.stages[event.toStage] })
                        : text.events[event.kind as keyof typeof text.events] ?? event.kind}
                    </strong>
                    {event.holdReason ? <small>{copy.holdReasons[event.holdReason]}</small> : null}
                    {event.note ? <small>{event.note}</small> : null}
                    <small>{fill(text.eventBy, { name: event.actor, time: format.dateTime(event.createdAt) })}</small>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="panel">
            <header className="panel-head compact"><div className="panel-title"><h2>{text.tripsTitle}</h2></div></header>
            <div className="fleet-panel-body">
              {card.trips.length === 0 ? <p className="empty-state">{text.noTrips}</p> : (
                <ul className="fleet-task-list">
                  {card.trips.map((trip) => (
                    <li key={trip.id}>
                      <div>
                        <strong>TR-{trip.number} · {trip.destination ?? "—"}</strong>
                        <small>{trip.traveler} · {format.dateTime(trip.startedAt)}{trip.endedAt ? ` → ${format.dateTime(trip.endedAt)}` : ""}</small>
                      </div>
                      <span className={`status sm ${trip.endedAt ? "tone-success" : "tone-info"}`}>{trip.endedAt ? copy.trips.statuses.completed : copy.trips.statuses.active}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          <section className="panel">
            <header className="panel-head compact"><div className="panel-title"><h2>{text.notesTitle}</h2></div></header>
            <div className="fleet-panel-body">
              <p className={card.notes ? "fleet-notes" : "empty-state"}>{card.notes ?? text.noNotes}</p>
            </div>
          </section>
        </aside>
      </div>

      {editable ? (
        <CardFormDialog
          key={editKey}
          open={editOpen}
          onClose={() => setEditOpen(false)}
          onSaved={(message) => { setEditOpen(false); done(message); }}
          copy={copy}
          branches={branches}
          centers={centers}
          card={card}
        />
      ) : null}
      {toast.node}
    </>
  );
}

