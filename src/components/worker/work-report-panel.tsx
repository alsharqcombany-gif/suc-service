"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters, toLocalInput } from "@/components/fleet/format";
import { useToast } from "@/components/fleet/toast";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import { DIFFICULTIES, DURATION_MAX_MINUTES, NOTES_MAX, TITLE_MAX, type WorkError, type WorkReport } from "@/features/work/model";
import type { VehicleChoice } from "@/features/work/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

const STATUS_TONE = { pending: "tone-warning", approved: "tone-success", rejected: "tone-danger" } as const;

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  vehicles: VehicleChoice[] | null;
  /** null: the list could not be loaded. */
  reports: WorkReport[] | null;
  generatedAt: string;
}>;

/** Worker dashboard: record completed work with one photo, and follow its review by Follow-up. */
export function WorkReportPanel({ locale, messages, vehicles, reports, generatedAt }: Props) {
  const copy = messages.monitor.work;
  const review = messages.monitor.review;
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const now = Date.parse(generatedAt);
  const formRef = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const maxLocal = toLocalInput(new Date(now).toISOString());

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const photo = data.get("photo");
    if (!(photo instanceof File) || photo.size === 0) return setError(copy.errors.invalidFile);
    if (photo.size > PHOTO_MAX_BYTES) return setError(copy.errors.tooLarge);
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/work-reports", { method: "POST", body: data, credentials: "same-origin" });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        const key = (body.error && body.error in copy.errors ? body.error : "failed") as WorkError;
        setError(copy.errors[key]);
        return;
      }
      form.reset();
      toast.show(copy.submitted);
      router.refresh();
    } catch {
      setError(copy.errors.failed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <article className="panel">
        <header className="panel-head">
          <div className="panel-title"><h2>{copy.title}</h2><p>{copy.description}</p></div>
        </header>
        <form ref={formRef} className="form-stack fleet-panel-body" onSubmit={submit} aria-busy={busy || undefined}>
          <fieldset className="fleet-fieldset" disabled={busy}>
            <label className="field">
              <span className="field-label">{copy.fields.title} <span className="required">*</span></span>
              <input className="input" name="title" required minLength={2} maxLength={TITLE_MAX} placeholder={copy.fields.titlePlaceholder} />
            </label>
            <div className="form-row">
              <label className="field">
                <span className="field-label">{copy.fields.vehicle}</span>
                <select className="select" name="vehicleId" defaultValue="">
                  <option value="">{copy.fields.noVehicle}</option>
                  {(vehicles ?? []).map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate}{vehicle.branch ? ` · ${vehicle.branch}` : ""}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field-label">{copy.fields.difficulty} <span className="required">*</span></span>
                <select className="select" name="difficulty" required defaultValue="">
                  <option value="" disabled>{messages.fleet.detail.choose}</option>
                  {DIFFICULTIES.map((value) => <option key={value} value={value}>{messages.monitor.difficulties[value]}</option>)}
                </select>
              </label>
            </div>
            <div className="form-row">
              <label className="field">
                <span className="field-label">{copy.fields.duration} <span className="required">*</span></span>
                <input className="input" name="durationMinutes" type="number" inputMode="numeric" min={1} max={DURATION_MAX_MINUTES} step={1} required />
              </label>
              <label className="field">
                <span className="field-label">{copy.fields.completedAt} <span className="required">*</span></span>
                <input className="input" name="completedAt" type="datetime-local" required max={maxLocal} defaultValue={maxLocal} />
              </label>
            </div>
            <label className="field">
              <span className="field-label">{copy.fields.notes}</span>
              <textarea className="textarea" name="notes" rows={2} maxLength={NOTES_MAX} />
            </label>
            <label className="field">
              <span className="field-label">{copy.fields.photo} <span className="required">*</span></span>
              <input className="input" name="photo" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" required />
              <small className="field-hint">{copy.fields.photoHint}</small>
            </label>
            {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
            <div className="form-actions">
              <button className="btn primary" type="submit" aria-busy={busy || undefined}>{busy ? copy.submitting : copy.submit}</button>
            </div>
          </fieldset>
        </form>
      </article>

      <article className="panel">
        <header className="panel-head">
          <div className="panel-title"><h2>{copy.historyTitle}</h2><p>{copy.historyDescription}</p></div>
        </header>
        {reports === null ? (
          <p className="notice tone-warning" role="status">{copy.loadError}</p>
        ) : reports.length === 0 ? (
          <p className="empty-state">{copy.empty}</p>
        ) : (
          <div className="row-list">
            {reports.map((report) => (
              <div className="row-item" key={report.id}>
                <div className="row-text">
                  <strong>{report.title}</strong>
                  <small>
                    {[report.vehicle, messages.monitor.difficulties[report.difficulty], fill(messages.monitor.durationValue, { minutes: format.number(report.durationMinutes) }), format.ago(report.createdAt, now)].filter(Boolean).join(" · ")}
                  </small>
                  {report.reviewNote ? <small>{fill(copy.reviewNote, { note: report.reviewNote })}</small> : null}
                </div>
                <span className={`status sm ${STATUS_TONE[report.status]}`}>{review.statuses[report.status]}</span>
              </div>
            ))}
          </div>
        )}
      </article>
      {toast.node}
    </>
  );
}
