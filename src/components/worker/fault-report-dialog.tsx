"use client";

import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, CheckIcon, SendIcon, WarningIcon } from "@/components/fleet/modal-icons";
import { compressImage } from "@/components/media/compress-image";
import { useVoiceRecorder, voiceClock } from "@/components/media/use-voice-recorder";
import { MicIcon, StopIcon, TrashIcon } from "@/components/media/voice-icons";
import { loadFaultReportForm } from "@/features/faults/actions";
import { FAULT_DESCRIPTION_MAX, FAULT_PHOTOS_MAX, faultCategoryName, type FaultError } from "@/features/faults/model";
import type { FaultForm } from "@/features/faults/server";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import { VOICE_MAX_BYTES, VOICE_MAX_SECONDS, type WorkReport } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { TaskPhotoField } from "./task-photos";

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
 * Supervisor's alert level), reason (required), photos and a voice recording (optional). The report is sent
 * first, then the photos one by one. Only for a task on a vehicle.
 */
export function FaultReportButton({ report, locale, messages, disabled }: Readonly<{ report: WorkReport; locale: Locale; messages: Messages; disabled?: boolean }>) {
  const copy = messages.faults;
  const text = copy.report;
  const router = useRouter();
  const format = formatters(locale);
  const titleId = useId();
  const [stage, setStage] = useState<Stage>({ kind: "closed" });
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState("");
  const [photos, setPhotos] = useState<File[]>([]);
  const [voice, setVoice] = useState<Blob | null>(null);
  const [confirm, confirmNode] = useConfirm();
  const previews = useMemo(() => photos.map((file) => URL.createObjectURL(file)), [photos]);
  useEffect(() => () => previews.forEach((url) => URL.revokeObjectURL(url)), [previews]);
  const recorder = useVoiceRecorder({ maxSeconds: VOICE_MAX_SECONDS, onChange: setVoice });
  const recording = recorder.state === "recording";
  const form = stage.kind === "form" ? stage.form : null;
  const category = form?.categories.find((item) => item.id === categoryId);
  const plate = form?.plate ?? report.vehicle ?? "—";

  if (!report.vehicle) return null;

  async function start() {
    setLoading(true);
    const result = await loadFaultReportForm(report.id, locale).catch(() => ({ ok: false as const, error: "failed" as const }));
    setLoading(false);
    if (!result.ok) return setStage({ kind: "notice", text: copy.errors[result.error], tone: "danger" });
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
    setStage({ kind: "form", form: loaded });
  }

  function close() {
    if (sending) return;
    if (recording) recorder.remove();
    const sent = stage.kind === "sent";
    setStage({ kind: "closed" });
    // The task may have ended (transferred): the page shows what is current.
    if (sent) router.refresh();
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
    data.set("description", String(fields.get("description") ?? ""));
    if (voice) data.set("voice", voice, "voice");
    setSending(true);
    setError(null);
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
      <button type="button" className="btn secondary" onClick={() => void start()} disabled={disabled || loading} aria-busy={loading || undefined}>
        <WarningIcon />{loading ? text.loading : text.button}
      </button>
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
              <label className="field">
                <span className="field-label">{text.category} <span className="required">*</span></span>
                <select className="select" name="category" required value={categoryId} onChange={(event) => setCategoryId(event.currentTarget.value)}
                  aria-invalid={error === copy.errors.invalidCategory || undefined} aria-describedby={`${titleId}-level`}>
                  <option value="" disabled>{text.categoryPlaceholder}</option>
                  {form.categories.map((item) => (
                    <option key={item.id} value={item.id}>{faultCategoryName(item.names, locale)}{item.level === "critical" ? ` · ${copy.levels.critical}` : ""}</option>
                  ))}
                </select>
                <small id={`${titleId}-level`} className={`field-hint${category?.level === "critical" ? " tone-warning-text" : ""}`}>
                  {category ? (category.level === "critical" ? text.criticalHint : text.normalHint) : null}
                </small>
              </label>
              <label className="field">
                <span className="field-label">{text.details} <span className="required">*</span></span>
                <textarea className="textarea" name="description" rows={3} required minLength={2} maxLength={FAULT_DESCRIPTION_MAX} placeholder={text.detailsPlaceholder}
                  aria-invalid={error === copy.errors.invalidDescription || undefined} />
              </label>
              <div className="field">
                <span className="field-label" id={`${titleId}-voice`}>{text.voice} <small className="field-hint">({text.optional})</small></span>
                <VoiceNote messages={messages} labelId={`${titleId}-voice`} recorder={recorder} disabled={sending} />
              </div>
              <TaskPhotoField messages={messages} title={text.photos} min={0} count={photos.length} previews={previews} max={FAULT_PHOTOS_MAX}
                busyLabel={progress ? fill(text.uploading, { done: format.number(progress.done), total: format.number(progress.total) }) : null}
                disabled={sending} onFiles={(files) => void addPhotos(files)} onRemove={(index) => setPhotos((current) => current.filter((_, at) => at !== index))} />
              <p className={`notice ${form.action === "transfer" ? "tone-warning" : ""}`} role="note">{form.action === "transfer" ? text.transferNote : text.continueNote}</p>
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

/** An optional voice note beside the written reason: record, stop, play back or delete (the composer's look). */
function VoiceNote({ messages, labelId, recorder, disabled }: Readonly<{ messages: Messages; labelId: string; recorder: ReturnType<typeof useVoiceRecorder>; disabled: boolean }>) {
  const voice = messages.monitor.work.voice;
  const { state, problem, seconds, url, start, stop, remove } = recorder;
  return (
    <div className="composer-wrap" role="group" aria-labelledby={labelId}>
      <div className={`composer is-${state}`}>
        {state === "idle" ? (
          <button type="button" className="btn secondary sm" onClick={() => void start()} disabled={disabled}><MicIcon />{voice.record}</button>
        ) : state === "recording" ? (
          <>
            <button type="button" className="composer-icon is-quiet" onClick={remove} aria-label={voice.delete} title={voice.delete}><TrashIcon /></button>
            <span className="composer-recording" role="status"><span className="composer-dot" aria-hidden="true" />{fill(voice.recording, { time: voiceClock(seconds) })}</span>
            <button type="button" className="composer-icon is-recording" onClick={stop} aria-label={voice.stop} title={voice.stop}><StopIcon /></button>
          </>
        ) : (
          <>
            {url ? <audio className="composer-audio" controls src={url} aria-label={fill(voice.recorded, { time: voiceClock(seconds) })} /> : null}
            <button type="button" className="composer-icon is-quiet" onClick={remove} disabled={disabled} aria-label={voice.delete} title={voice.delete}><TrashIcon /></button>
          </>
        )}
      </div>
      {problem ? <small className="field-hint tone-warning-text" role="status">{voice[problem]}</small> : null}
    </div>
  );
}
