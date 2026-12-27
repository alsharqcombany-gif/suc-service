"use client";

import Link from "next/link";
import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { BackLink } from "@/components/layout/back-link";
import { addCardTask, completeCardTask, saveCardInspection } from "@/features/maintenance/actions";
import { cardCode, isPastDue, nextFollowUpAt, stageProgress } from "@/features/maintenance/model";
import type { CardDetail, CenterOption } from "@/features/maintenance/server";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import { compressImage } from "@/components/media/compress-image";
import { PhotoPreview } from "@/components/media/photo-preview";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { TaskPhotoField } from "@/components/worker/task-photos";
import { CardFormDialog } from "./card-form-dialog";
import { fill, formatters } from "./format";
import { StageForm } from "./stage-form";
import { useToast } from "./toast";
import { PRIORITY_TONE, STAGE_TONE } from "./tones";
import { fleetPaths, SUPERVISOR_VIEW, type FleetView } from "./view";
import { tripHref } from "@/components/admin/feed-item-href";
import { BackIcon, CameraIcon, CarIcon, CheckIcon, ClipboardIcon, ClockIcon, EditIcon, FlagIcon, RouteIcon } from "@/components/fleet/modal-icons";
import { ModalTabPanel, ModalTabs } from "@/components/fleet/modal";
import { faultTypeLabel, type FaultCategory } from "@/features/maintenance/fault-types";
import { useViewOnly } from "@/components/layout/view-only";
import { Card } from "@/components/layout/card";
import { useContentText } from "@/components/i18n/content-text";
import { OnDevice } from "@/components/offline/on-device";
import { useOffline } from "@/components/offline/offline-provider";
import { useCardRecord, useLocalCard, useRefresh, type Sent } from "@/components/offline/use-local";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  card: CardDetail;
  centers: readonly CenterOption[];
  /** Fault categories for the edit form (Supervisor page); other views leave it out. */
  faultTypes?: readonly FaultCategory[];
  generatedAt: string;
  canUploadPhotos: boolean;
  /** Read-only monitoring (Follow-up) hides every edit control. Defaults to the Supervisor view. */
  view?: FleetView;
  /** Extra heading actions (Follow-up: bookmark). */
  actions?: ReactNode;
  /** Shown under the heading: the delay panel (and Follow-up's "Request update"). */
  notice?: ReactNode;
  /** Read-only views: an action shown inside the Status panel, under the stage (e.g. Follow-up "Request update"). */
  statusAction?: ReactNode;
  /** The status is shown by `notice` itself (one card with the delay, `CardStatusSummary`): no Status panel of its own. */
  statusInNotice?: boolean;
}>;

type PhotoError = keyof Messages["fleet"]["detail"]["photoErrors"];
type WorkTab = "details" | "status" | "tasks" | "inspection" | "photos" | "trips" | "history";

/** A work tab's label with its item count, when it has items. */
const tabLabel = (title: string, count: number) => (count > 0 ? `${title} (${count})` : title);

/**
 * A read-only card's status: stage, progress, last update, and an optional action (e.g. Follow-up "Request update")
 * under a divider. Shown at the top of the Status tab's single card (user request 2026-12-17).
 */
export function CardStatusSummary({ locale, messages, card, generatedAt, action }: Readonly<{
  locale: Locale;
  messages: Messages;
  card: Pick<CardDetail, "stage" | "holdResumeStage" | "updatedAt" | "openedBy">;
  generatedAt: string;
  action?: ReactNode;
}>) {
  const copy = messages.fleet;
  const format = formatters(locale);
  return (
    <>
      <div className="fleet-status-current">
        <span className={`status ${STAGE_TONE[card.stage]}`}>{copy.stages[card.stage]}</span>
        <div className="progress thin" role="presentation"><i style={{ ["--value" as string]: `${Math.round(stageProgress(card.stage, card.holdResumeStage) * 100)}%` }} /></div>
        <small>{fill(copy.detail.updatedBy, { time: format.ago(card.updatedAt, Date.parse(generatedAt)), name: card.openedBy })}</small>
      </div>
      {action ? <div className="fleet-status-action">{action}</div> : null}
    </>
  );
}

export function CardDetailView({ locale, messages, card: serverCard, centers, faultTypes = [], generatedAt, canUploadPhotos: canUploadProp, view: viewProp = SUPERVISOR_VIEW, actions, notice, statusAction, statusInNotice = false }: Props) {
  const tx = useContentText();
  // Viewing another account: the read-only view (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  const view: FleetView = viewOnly ? { ...viewProp, readOnly: true } : viewProp;
  const canUploadPhotos = canUploadProp && !viewOnly;
  const copy = messages.fleet;
  const text = copy.detail;
  const refresh = useRefresh();
  const offline = useOffline();
  const record = useCardRecord();
  const card = useLocalCard(serverCard, centers, "");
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
  const [workTab, setWorkTab] = useState<WorkTab>("details");
  const code = cardCode(card.number);
  const followUp = nextFollowUpAt(card);
  const actualHours = card.closedAt ? (Date.parse(card.closedAt) - Date.parse(card.workshopEntryAt ?? card.openedAt)) / 3_600_000 : null;

  function done(message: string, recorded = record !== null) {
    toast.show(message);
    refresh(recorded);
  }
  const refusal = (sent: Extract<Sent, { ok: false }>) => sent.message ?? copy.cardErrors[(sent.error in copy.cardErrors ? sent.error : "failed") as keyof typeof copy.cardErrors];
  /** "Saved on your device…" without a connection, or what is said today. */
  const doneText = (sent: Extract<Sent, { ok: true }>, message: string) => (sent.saved && offline ? offline.copy.saved.toast : message);

  function saveInspection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    startInspection(async () => {
      if (record) {
        const sent = await record(card, "card.inspection", { input: data });
        if (!sent.ok) {
          if (sent.error === "stale") refresh();
          return setInspectionError(refusal(sent));
        }
        setInspectionError(null);
        return done(doneText(sent, text.inspectionSaved));
      }
      const result = await saveCardInspection(card.id, { ...data, updatedAt: card.updatedAt }).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) {
        // The card changed meanwhile: read it again, so saving once more works; what was typed stays.
        if (result.error === "stale") refresh();
        return setInspectionError(copy.cardErrors[result.error]);
      }
      setInspectionError(null);
      done(text.inspectionSaved);
    });
  }

  function addTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const title = new FormData(formElement).get("title");
    startTask(async () => {
      if (record) {
        const sent = await record(card, "card.addTask", { title });
        if (!sent.ok) return setTaskError(refusal(sent));
        setTaskError(null);
        formElement.reset();
        return done(doneText(sent, copy.common.updatedToast));
      }
      const result = await addCardTask(card.id, title).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setTaskError(copy.cardErrors[result.error]);
      setTaskError(null);
      formElement.reset();
      done(copy.common.updatedToast);
    });
  }

  function completeTask(taskId: string) {
    startTask(async () => {
      if (record) {
        const sent = await record(card, "card.completeTask", { taskId });
        if (!sent.ok) return setTaskError(refusal(sent));
        setTaskError(null);
        return done(doneText(sent, copy.common.updatedToast));
      }
      const result = await completeCardTask(card.id, taskId).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setTaskError(copy.cardErrors[result.error]);
      setTaskError(null);
      done(copy.common.updatedToast);
    });
  }

  /** Uploads the chosen photos one by one; stops at the first failure and shows its reason. */
  async function uploadPhotos(chosen: readonly File[]) {
    setUploading(true);
    setPhotoError(null);
    try {
      // Compressed on the device first (global image rule); the server stores nothing else.
      const compressed = await Promise.all(chosen.map((file) => compressImage(file).catch(() => null)));
      const files = compressed.filter((file): file is File => file !== null);
      if (files.length < chosen.length) return setPhotoError(text.photoErrors.invalidFile);
      if (files.some((file) => file.size > PHOTO_MAX_BYTES)) return setPhotoError(text.photoErrors.tooLarge);
      if (record) {
        // Each photo is safe once it is on the device, and goes by itself: one that fails does not hold the others.
        const sent = await Promise.all(files.map((file) => record(card, "card.photo", {}, [{ field: "photo", blob: file, name: "photo.jpg" }])));
        const failed = sent.find((answer) => !answer.ok);
        if (failed && !failed.ok) return setPhotoError(failed.message ?? text.photoErrors[(failed.error in text.photoErrors ? failed.error : "failed") as PhotoError]);
        return done(sent.some((answer) => answer.ok && answer.saved) && offline ? offline.copy.saved.photo : text.photoUploaded);
      }
      for (const file of files) {
        const form = new FormData();
        form.set("cardId", card.id);
        form.set("photo", file, file.name);
        const response = await fetch("/api/maintenance-photos", { method: "POST", body: form, credentials: "same-origin" });
        if (!response.ok) {
          const body = (await response.json().catch(() => ({}))) as { error?: string };
          const key = (body.error && body.error in text.photoErrors ? body.error : "failed") as PhotoError;
          setPhotoError(text.photoErrors[key]);
          refresh();
          return;
        }
      }
      done(text.photoUploaded);
    } catch {
      setPhotoError(text.photoErrors.failed);
    } finally {
      setUploading(false);
    }
  }

  const info: [string, string][] = [
    [text.info.faultType, tx(faultTypeLabel(card.faultType, card.faultTypeNames, locale, copy.faultTypes))],
    [text.info.workshop, card.centerName ? `${tx(card.centerName)} ${card.centerKind ? fill(text.workshopKindSuffix, { kind: copy.workshopKinds[card.centerKind] }) : ""}` : "—"],
    [text.info.branch, tx(card.branchName)],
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
      ? [[text.info.holdReason, card.holdReason === "other" && card.holdNote ? tx(card.holdNote) : copy.holdReasons[card.holdReason]] as [string, string]]
      : []),
    ...(card.closedBy ? [[text.info.closedBy, `${card.closedBy} · ${format.dateTime(card.closedAt)}`] as [string, string]] : []),
  ];

  return (
    <>
      <section className="page-heading fleet-detail-head" aria-labelledby="fleet-card-title">
        <div>
          <BackLink href={paths.cards} label={text.back} backLabel={messages.common.back}><BackIcon /></BackLink>
          <small className="eyebrow">{tx(faultTypeLabel(card.faultType, card.faultTypeNames, locale, copy.faultTypes))} · {code}</small>
          <h1 id="fleet-card-title">{paths.vehicle ? <Link href={paths.vehicle(card.vehicleId, card.branchId)}>{card.plate}</Link> : card.plate}</h1>
          <p>{[tx(card.centerName), tx(card.branchName)].filter(Boolean).join(" · ")}</p>
          <OnDevice record={card} />
        </div>
        <div className="page-heading-actions">
          <span className={`status ${STAGE_TONE[card.stage]}`}>{copy.stages[card.stage]}</span>
          <span className={`status ${PRIORITY_TONE[card.priority]}`}>{copy.priorities[card.priority]}</span>
          {isPastDue(card, now) ? <span className="status tone-danger">{copy.cards.pastDue}</span> : null}
          {editable ? <button type="button" className="btn" onClick={() => { setEditKey((value) => value + 1); setEditOpen(true); }}><EditIcon />{text.edit}</button> : null}
          {actions}
        </div>
      </section>
      <div className="progress thin fleet-stage-progress" role="presentation"><i style={{ ["--value" as string]: `${Math.round(stageProgress(card.stage, card.holdResumeStage) * 100)}%` }} /></div>
      {/* Card page (user request 2026-12-13): the whole page is one set of tabs; the first holds the card data. */}
      <section className="fleet-work-tabs" aria-label={text.workTitle}>
        <ModalTabs
          idPrefix="fleet-work"
          label={text.workTitle}
          tabs={[
            { id: "details", label: text.infoTitle, icon: <CarIcon /> },
            { id: "status", label: text.statusTab, icon: <FlagIcon /> },
            { id: "tasks", label: tabLabel(text.tasksTitle, card.tasks.length), icon: <CheckIcon /> },
            { id: "inspection", label: text.inspectionTitle, icon: <ClipboardIcon /> },
            { id: "photos", label: tabLabel(text.photosTitle, card.photos.length), icon: <CameraIcon /> },
            { id: "trips", label: tabLabel(text.tripsTitle, card.trips.length), icon: <RouteIcon /> },
            { id: "history", label: text.historyTitle, icon: <ClockIcon /> },
          ]}
          active={workTab}
          onSelect={setWorkTab}
        />
        <ModalTabPanel idPrefix="fleet-work" tab="details" active={workTab === "details"}>
          <p className="fleet-tab-intro">{fill(text.updatedBy, { time: format.ago(card.updatedAt, now), name: card.openedBy })}</p>
          <dl className="info-grid fleet-info-grid">
            {info.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
          <div className={`fleet-note-pair${view.showMoney ? " has-cost" : ""}`}>
            <div className="fleet-note-box">
              <b>{text.faultDescription}</b>
              <p>{tx(card.description) ?? tx(card.title)}</p>
            </div>
            <div className="fleet-note-box">
              <b>{text.notesTitle}</b>
              <p className={card.notes ? undefined : "cell-muted"}>{tx(card.notes) ?? text.noNotes}</p>
            </div>
            {view.showMoney ? (
              <div className="fleet-note-box fleet-cost-box">
                <b>{text.costTitle}</b>
                <dl className="fleet-cost-list">
                  <div><dt>{text.estimatedCost}</dt><dd>{format.money(card.estimatedCost)}</dd></div>
                  <div><dt>{text.actualCost}</dt><dd>{format.money(card.actualCost)}</dd></div>
                  <div><dt>{text.paid}</dt><dd>{format.money(card.paid)}</dd></div>
                  <div><dt>{text.actualDuration}</dt><dd>{actualHours !== null && actualHours >= 0 ? fill(copy.common.hoursValue, { value: format.number(Math.round(actualHours * 10) / 10) }) : "—"}</dd></div>
                </dl>
              </div>
            ) : null}
          </div>
        </ModalTabPanel>
        <ModalTabPanel idPrefix="fleet-work" tab="status" active={workTab === "status"}>
          {/* Read-only (user request 2026-12-17): a narrow Status panel holding the stage and its action, beside a
              wide delay panel, instead of loose pieces stacked at the top of two columns. */}
          <div className={`fleet-status-grid${view.readOnly ? " is-readonly" : ""}`}>
            {statusInNotice && view.readOnly ? null : <Card kind="content" className="fleet-status-panel" compact title={text.statusTitle}><div className="fleet-panel-body">
                {view.readOnly
                  ? <CardStatusSummary locale={locale} messages={messages} card={card} generatedAt={generatedAt} action={statusAction} />
                  : <StageForm key={`${card.stage}|${card.holdResumeStage ?? ""}`} card={card} copy={copy} onDone={done} />}
              </div></Card>}
            {notice}
          </div>
        </ModalTabPanel>
        <ModalTabPanel idPrefix="fleet-work" tab="tasks" active={workTab === "tasks"}>
          <p className="fleet-tab-intro">{text.tasksDescription}</p>
          {card.tasks.length === 0 ? <p className="empty-state">{text.noTasks}</p> : (
            <ul className="fleet-task-list">
              {card.tasks.map((task) => (
                <li key={task.id} className={task.completedAt ? "is-done" : undefined}>
                  <div>
                    <strong>{tx(task.title)}</strong>
                    {task.completedAt ? <small>{fill(text.taskDone, { time: format.dateTime(task.completedAt), name: task.completedBy ?? "—" })}</small> : null}
                  </div>
                  {!task.completedAt && editable && !task.id.startsWith("local:") ? (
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
        </ModalTabPanel>
        <ModalTabPanel idPrefix="fleet-work" tab="inspection" active={workTab === "inspection"}>
          <div className="fleet-tab-intro-row">
            <p className="fleet-tab-intro">{text.inspectionDescription}</p>
            <span className={`status sm ${card.inspectionApproved ? "tone-success" : "tone-neutral"}`}>{card.inspectionApproved ? text.approved : text.notApproved}</span>
          </div>
          {card.inspection ? <p className="fleet-panel-meta">{fill(text.inspectionBy, { name: card.inspection.by, time: format.dateTime(card.inspection.at) })}</p> : null}
          {/* Starts again only when the inspection itself changed: any other change to the card (a payment, a new date, the
              card's own edit) emptied what was being typed (user report 2026-12-26). */}
          <form key={JSON.stringify(card.inspection)} className="form-stack" onSubmit={saveInspection} aria-busy={inspectionPending || undefined}>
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
        </ModalTabPanel>
        <ModalTabPanel idPrefix="fleet-work" tab="photos" active={workTab === "photos"}>
          {editable && canUploadPhotos ? (
            <div data-unsaved={uploading || undefined}><TaskPhotoField
              messages={messages}
              title={text.addPhoto}
              min={null}
              max={null}
              count={card.photos.length}
              previews={[]}
              hint={text.photosLimit}
              busyLabel={uploading ? text.uploading : null}
              disabled={uploading}
              onFiles={(files) => void uploadPhotos(files)}
            /></div>
          ) : null}
          {photoError ? <p className="notice tone-danger" role="alert">{photoError}</p> : null}
          {card.photos.length === 0 ? <p className="empty-state">{text.noPhotos}</p> : (
            <div className="fleet-photo-grid">
              {card.photos.flatMap((photo) => photo.url ? [{ id: photo.id, src: photo.url, alt: fill(text.photoAlt, { time: format.dateTime(photo.createdAt) }) }] : []).map((photo, index, shown) => (
                <PhotoPreview key={photo.id} messages={messages} photos={shown} index={index} lazy />
              ))}
            </div>
          )}
          {/* The record stays when its file was deleted after 90 days (2026-12-24). */}
          {card.photos.some((photo) => !photo.url) ? <p className="field-hint">{messages.communicationsPage.fileExpired}</p> : null}
        </ModalTabPanel>
        <ModalTabPanel idPrefix="fleet-work" tab="trips" active={workTab === "trips"}>
          {card.trips.length === 0 ? <p className="empty-state">{text.noTrips}</p> : (
            <ul className="fleet-task-list">
              {card.trips.map((trip) => (
                <li key={trip.id}>
                  <div>
                    {/* Follow-up and the Admin track trips: each opens on the traveler's tracking page (2026-12-17). */}
                    <strong>
                      {view.section !== "supervisor" && trip.travelerId
                        ? <Link href={tripHref(trip.travelerId, trip.id, trip.endedAt !== null)}>TR-{trip.number}</Link>
                        : <>TR-{trip.number}</>} · {tx(trip.destination) ?? "—"}
                    </strong>
                    <small>{trip.traveler} · {format.dateTime(trip.startedAt)}{trip.endedAt ? ` → ${format.dateTime(trip.endedAt)}` : ""}</small>
                  </div>
                  <span className={`status sm ${trip.endedAt ? "tone-success" : "tone-info"}`}>{trip.endedAt ? copy.trips.statuses.completed : copy.trips.statuses.active}</span>
                </li>
              ))}
            </ul>
          )}
        </ModalTabPanel>
        <ModalTabPanel idPrefix="fleet-work" tab="history" active={workTab === "history"}>
          <p className="fleet-tab-intro">{text.historyDescription}</p>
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
                  {event.note ? <small>{tx(event.note)}</small> : null}
                  <small>{fill(text.eventBy, { name: event.actor, time: format.dateTime(event.createdAt) })}</small>
                </div>
              </div>
            ))}
          </div>
        </ModalTabPanel>
      </section>

      {editable ? (
        <CardFormDialog
          key={editKey}
          open={editOpen}
          onClose={() => setEditOpen(false)}
          onSaved={(message) => { setEditOpen(false); done(message); }}
          copy={copy}
          messages={messages}
          centers={centers}
          locale={locale}
          faultTypes={faultTypes}
          card={card}
        />
      ) : null}
      {toast.node}
    </>
  );
}

