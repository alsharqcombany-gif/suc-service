"use client";

import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, CheckIcon, SendIcon, WarningIcon } from "@/components/fleet/modal-icons";
import { compressImage } from "@/components/media/compress-image";
import { loadFaultReportForm } from "@/features/faults/actions";
import { FAULT_DESCRIPTION_MAX, FAULT_PHOTOS_MAX, faultCategoryName, type FaultError } from "@/features/faults/model";
import type { FaultForm } from "@/features/faults/server";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import { VOICE_MAX_BYTES, type WorkReport } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { TaskPhotoField } from "./task-photos";
import { DescriptionComposer } from "./voice-recorder";
import { useContentText } from "@/components/i18n/content-text";
import { useOffline } from "@/components/offline/offline-provider";
import { FormDraft } from "@/components/offline/form-draft";
import { useRecord, useRefresh } from "@/components/offline/use-local";
import type { NewOp } from "@/features/offline/client/db";
import { faultBasicsHere } from "@/features/offline/client/worker";
import { isUnsent } from "@/features/offline/model";

type Stage = { kind: "closed" } | { kind: "form"; form: FaultForm } | { kind: "notice"; text: string; tone: "warning" | "danger" } | { kind: "sent"; text: string };

async function postFault(reportId: string, data: FormData): Promise<{ ok: true; faultId: string; transferred: boolean } | { ok: false; error: FaultError }> {
  try {
    const response = await fetch(`/api/work-reports/${reportId}/fault`, { method: "POST", body: data, credentials: "same-origin" });
    const body = (await response.json().catch(() => ({}))) as { error?: FaultError; faultId?: string; transferred?: boolean };
    return response.ok && body.faultId ? { ok: true, faultId: body.faultId, transferred: body.transferred === true } : { ok: false, error: body.error ?? "failed" };
  } catch {
    return { ok: false, error: "failed" };
  }
}

async function postPhoto(faultId: string, photo: File): Promise<boolean> {
  const data = new FormData();
  data.set("photo", photo, photo.name);
  try {
    const response = await fetch(`/api/vehicle-faults/${faultId}/photos`, { method: "POST", body: data, credentials: "same-origin" });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * «اكتشاف عطل» on the Worker's task in progress (user request 2026-12-22): the fourth button. It asks "Are you
 * sure?" (saying what happens to the task, as the Admin set for its type), then a form: category (sets the
 * Supervisor's alert level), reason (required, written or recorded) and photos (optional). The report is sent
 * first, then the photos one by one. Only for a task on a vehicle.
 */
export function FaultReportButton({ report, locale, messages, disabled, onDone, example, exampleText }: Readonly<{ report: WorkReport; locale: Locale; messages: Messages; disabled?: boolean; /** The report was sent and its dialog closed. */ onDone?: () => void; /** First-use tour: the form alone, open with this example. */ example?: FaultForm; exampleText?: string }>) {
  const tx = useContentText();
  const copy = messages.faults;
  const text = copy.report;
  const refresh = useRefresh();
  const offline = useOffline();
  const record = useRecord();
  const format = formatters(locale);
  const titleId = useId();
  const [stage, setStage] = useState<Stage>(example ? { kind: "form", form: example } : { kind: "closed" });
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState(example?.categories[0]?.id ?? "");
  const [photos, setPhotos] = useState<File[]>([]);
  const [voice, setVoice] = useState<Blob | null>(null);
  const [confirm, confirmNode] = useConfirm();
  const previews = useMemo(() => photos.map((file) => URL.createObjectURL(file)), [photos]);
  useEffect(() => () => previews.forEach((url) => URL.revokeObjectURL(url)), [previews]);
  const [recording, setRecording] = useState(false);
  const [keptVoice, setKeptVoice] = useState<Readonly<{ voice: Blob }> | null>(null);
  const form = stage.kind === "form" ? stage.form : null;
  const plate = form?.plate ?? report.vehicle ?? "—";

  if (!report.vehicle) return null;

  /** The dialog's choices: the server's, or those kept on the device without a connection (or for a task that is only here). */
  async function loadForm(): Promise<{ ok: true; value: FaultForm } | { ok: false; error: FaultError; message?: string }> {
    const ops = record && offline ? offline.state.ops.filter((op) => op.entityId === report.id && isUnsent(op)) : [];
    const earlier = ops.find((op) => op.kind === "work.fault");
    if (offline && record && (!offline.state.online || earlier || ops.some((op) => op.kind === "work.start"))) {
      const here = await faultBasicsHere(report.taskType);
      if (!here) return { ok: false, error: "failed", message: `${offline.copy.live.title}. ${offline.copy.live.text}` };
      return { ok: true, value: { ...here, plate: report.vehicle, reportedAt: earlier ? new Date(earlier.capturedAt).toISOString() : null } };
    }
    return loadFaultReportForm(report.id, locale).catch(() => ({ ok: false as const, error: "failed" as const }));
  }

  async function start() {
    setLoading(true);
    const result = await loadForm();
    setLoading(false);
    if (!result.ok) return setStage({ kind: "notice", text: ("message" in result && result.message) || copy.errors[result.error], tone: "danger" });
    const loaded = result.value;
    if (loaded.reportedAt) return setStage({ kind: "notice", text: fill(text.alreadyReported, { time: format.time(loaded.reportedAt) }), tone: "warning" });
    if (loaded.categories.length === 0) return setStage({ kind: "notice", text: text.noCategories, tone: "warning" });
    const sure = await confirm({
      title: text.confirmTitle,
      message: fill(loaded.action === "transfer" ? text.confirmTransfer : text.confirmContinue, { plate: loaded.plate ?? report.vehicle ?? "—" }),
      confirmLabel: text.confirm,
      cancelLabel: text.cancel,
      tone: loaded.action === "transfer" ? "danger" : "brand",
      icon: <WarningIcon />,
    });
    if (!sure) return;
    setError(null);
    setCategoryId("");
    setPhotos([]);
    setVoice(null);
    setKeptVoice(null);
    setRecording(false);
    setStage({ kind: "form", form: loaded });
  }

  function close() {
    if (sending) return;
    const sent = stage.kind === "sent";
    setStage({ kind: "closed" });
    // The task may have ended (transferred): the page shows what is current.
    if (!sent) return;
    refresh(record !== null);
    onDone?.();
  }

  /** Compressed on the device first (global image rule); photos still too large are left out. */
  async function addPhotos(chosen: File[]) {
    const compressed = await Promise.all(chosen.map((file) => compressImage(file).catch(() => null)));
    const readable = compressed.filter((file): file is File => file !== null);
    const fitting = readable.filter((file) => file.size <= PHOTO_MAX_BYTES);
    setPhotos((current) => [...current, ...fitting].slice(0, FAULT_PHOTOS_MAX));
    setError(readable.length < chosen.length ? copy.errors.invalidFile : fitting.length < readable.length ? copy.errors.tooLarge : null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || sending || recording) return;
    if (voice && voice.size > VOICE_MAX_BYTES) return setError(copy.errors.voiceTooLarge);
    const fields = new FormData(event.currentTarget);
    const data = new FormData();
    data.set("category", categoryId);
    // Written or recorded: there is no text field while there is a recording.
    if (voice) data.set("voice", voice, "voice");
    else data.set("description", String(fields.get("description") ?? ""));
    setSending(true);
    setError(null);
    if (record && offline) {
      const id = crypto.randomUUID();
      const sent = await record([
        { id, kind: "work.fault", entityId: report.id, payload: { category: categoryId, description: String(fields.get("description") ?? "") }, files: voice ? [{ field: "voice", blob: voice, name: "voice" }] : [], label: report.vehicle, view: { transfer: form.action === "transfer" } },
        ...photos.map((photo): NewOp => ({ kind: "work.faultPhoto", entityId: report.id, files: [{ field: "photo", blob: photo, name: "photo.jpg" }], label: report.vehicle, needs: [id] })),
      ], { draft: `work.fault:${report.id}` }).catch(() => null);
      setSending(false);
      if (!sent?.ok) return setError(sent?.message ?? copy.errors[(sent && sent.error in copy.errors ? sent.error : "failed") as FaultError]);
      return setStage({ kind: "sent", text: sent.saved ? offline.copy.saved.toast : sent.result.transferred === true ? text.sentTransfer : text.sentContinue });
    }
    const created = await postFault(report.id, data);
    if (!created.ok) {
      setSending(false);
      return setError(copy.errors[created.error]);
    }
    let failed = 0;
    for (const [index, photo] of photos.entries()) {
      setProgress({ done: index + 1, total: photos.length });
      if (!(await postPhoto(created.faultId, photo))) failed += 1;
    }
    setProgress(null);
    setSending(false);
    const done = created.transferred ? text.sentTransfer : text.sentContinue;
    setStage({ kind: "sent", text: failed > 0 ? `${done} ${fill(text.photosFailed, { count: format.number(failed) })}` : done });
  }

  return (
    <>
      {example ? null : (
        <button type="button" className="btn danger" onClick={() => void start()} disabled={disabled || loading} aria-busy={loading || undefined}>
          <WarningIcon />{loading ? text.loading : text.button}
        </button>
      )}
      <FleetModal
        open={stage.kind !== "closed"}
        onClose={close}
        titleId={titleId}
        title={text.title}
        description={fill(text.subtitle, { plate })}
        wide={stage.kind === "form"}
        busy={sending}
        icon={<WarningIcon />}
        tone="danger"
      >
        {stage.kind === "notice" || stage.kind === "sent" ? (
          <>
            <p className={`notice ${stage.kind === "sent" ? "tone-success" : `tone-${stage.tone}`}`} role="status">{stage.text}</p>
            <ModalActions>
              <button type="button" className="btn primary" onClick={close}><CheckIcon />{messages.faults.supervisor.close}</button>
            </ModalActions>
          </>
        ) : form ? (
          <form className="fleet-form" onSubmit={(event) => void submit(event)} aria-busy={sending || undefined}>
            <fieldset className="fleet-fieldset" disabled={sending}>
              <FormDraft name={`work.fault:${report.id}`} state={{ photos, voice }} restore={(draft) => { setPhotos(draft.photos); if (draft.voice) setKeptVoice({ voice: draft.voice }); }} />
              <label className="field">
                <span className="field-label">{text.category} <span className="required">*</span></span>
                <select className="select" name="category" required value={categoryId} onChange={(event) => setCategoryId(event.currentTarget.value)}
                  aria-invalid={error === copy.errors.invalidCategory || undefined}>
                  <option value="" disabled>{text.categoryPlaceholder}</option>
                  {form.categories.map((item) => (
                    <option key={item.id} value={item.id}>{tx(faultCategoryName(item.names, locale))}{item.level === "critical" ? ` · ${copy.levels.critical}` : ""}</option>
                  ))}
                </select>
              </label>
              <div className="field">
                <span className="field-label" id={`${titleId}-reason`}>{text.details} <span className="required">*</span></span>
                <DescriptionComposer messages={messages} labelId={`${titleId}-reason`} name="description" maxLength={FAULT_DESCRIPTION_MAX} placeholder={text.detailsPlaceholder} initialText={exampleText}
                  disabled={sending} invalid={error === copy.errors.invalidDescription} onVoiceChange={setVoice} onRecordingChange={setRecording} restored={keptVoice} />
              </div>
              <TaskPhotoField messages={messages} title={text.photos} min={0} count={photos.length} previews={previews} max={FAULT_PHOTOS_MAX}
                busyLabel={progress ? fill(text.uploading, { done: format.number(progress.done), total: format.number(progress.total) }) : null}
                disabled={sending} onFiles={(files) => void addPhotos(files)} onRemove={(index) => setPhotos((current) => current.filter((_, at) => at !== index))} />
              {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
              <ModalActions>
                <button type="submit" className="btn primary" disabled={sending || recording} aria-busy={sending || undefined}><SendIcon />{sending ? text.submitting : text.submit}</button>
                <button type="button" className="btn secondary" onClick={close} disabled={sending}><CancelIcon />{text.cancel}</button>
              </ModalActions>
            </fieldset>
          </form>
        ) : null}
      </FleetModal>
      {confirmNode}
    </>
  );
}
