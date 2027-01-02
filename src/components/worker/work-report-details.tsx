"use client";

import { Fragment, type ReactNode } from "react";
import { useContentText } from "@/components/i18n/content-text";
import { fill, formatters } from "@/components/fleet/format";
import { PhotoPreview } from "@/components/media/photo-preview";
import { VoiceNote } from "@/components/media/voice-note";
import { TaskDescription } from "@/components/worker/task-description";
import type { ContentText } from "@/features/translation/model";
import type { HoldSummary } from "@/features/work/holds";
import { AUTO_CLOSE_TIMES, CONDITION_ITEMS, finishedOnTime, isFuelLevel, participantNames, readingsAsked, taskTypeName, type WorkReport } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/**
 * Everything recorded on one Worker task: before/after photos, facts, holds, readings, inspection, notes and
 * the review decision. Shared by Follow-up's review page (which adds its decision form as `children`) and the
 * Admin's read-only task page (2026-12-27). Rendered inside `.worker-task-card-body`.
 */
export function WorkReportDetails({ locale, messages, report, now, children }: Readonly<{ locale: Locale; messages: Messages; report: WorkReport; now: number; children?: ReactNode }>) {
  const tx = useContentText();
  const copy = messages.monitor.review;
  const work = messages.monitor.work;
  const format = formatters(locale);
  const decided = report.status === "approved" || report.status === "rejected";
  return (
    <>
      {(report.platePhotoUrls?.length ?? 0) + report.beforePhotoUrls.length + report.afterPhotoUrls.length > 0 ? (
        <div className="worker-task-photo-sides">
          {([["plate", report.platePhotoUrls ?? [], copy.facts.platePhoto], ["before", report.beforePhotoUrls, copy.facts.beforePhotos], ["after", report.afterPhotoUrls, copy.facts.afterPhotos]] as const).map(([phase, urls, label]) => urls.length > 0 ? (
            <section key={phase} aria-label={`${label} · ${fill(work.photosCount, { count: format.number(urls.length) })}`}>
              <small className="worker-task-photo-side">{label} · {format.number(urls.length)}</small>
              <div className="worker-task-photos">
                {urls.map((url, index) => (
                  <PhotoPreview key={url} messages={messages} photos={urls.map((each, at) => ({ src: each, alt: `${label} ${at + 1}` }))} index={index} lazy />
                ))}
              </div>
            </section>
          ) : null)}
        </div>
      ) : <div className="empty-state centered">{(report.photoCounts?.before ?? 0) + (report.photoCounts?.after ?? 0) > 0 ? messages.communicationsPage.fileExpired : copy.noPhoto}</div>}
      <div className="worker-task-card-info">
        <dl className="info-grid">
          <div><dt>{copy.facts.taskType}</dt><dd>{report.taskType ? tx(taskTypeName(report.taskType, report.taskTypeNames, locale, messages.monitor.taskTypes)) : "—"}</dd></div>
          <div><dt>{copy.facts.vehicle}</dt><dd>{report.vehicle ?? "—"}</dd></div>
          {report.startedAt ? <div><dt>{copy.facts.startedAt}</dt><dd>{format.dateTime(report.startedAt)}</dd></div> : null}
          {report.arrivedAt ? <div><dt>{messages.offline.saved.offlineLabel}</dt><dd>{fill(messages.offline.saved.arrived, { time: format.dateTime(report.arrivedAt) })}</dd></div> : null}
          <div><dt>{copy.facts.duration}</dt><dd>{report.durationMinutes ? fill(messages.monitor.durationValue, { minutes: format.number(report.durationMinutes) }) : "—"}</dd></div>
          {report.holds.entries.length > 0 ? <div><dt>{messages.operations.hold.label}</dt><dd>{format.number(report.holds.count)} · {fill(messages.monitor.durationValue, { minutes: format.number(report.holds.minutes) })}
            {/* Each hold or request: reason, length and who decided it. */}
            {report.holds.entries.map((hold) => (
              <Fragment key={hold.at}>
                <small className="hold-entry" dir="auto">{holdLine(hold, messages, format, tx)}</small>
                <VoiceNote url={hold.voiceUrl} gone={hold.voiceGone} label={messages.faults.report.voice} messages={messages} />
              </Fragment>
            ))}</dd></div> : null}
          {report.allottedMinutes !== null ? (
            <div>
              <dt>{copy.facts.allotted}</dt>
              <dd>
                {fill(messages.monitor.durationValue, { minutes: format.number(report.allottedMinutes) })}
                {finishedOnTime(report) !== null ? <> <span className={`status sm no-dot ${finishedOnTime(report) ? "tone-success" : "tone-danger"}`}>{finishedOnTime(report) ? messages.monitor.onTime : messages.monitor.late}</span></> : null}
                {report.autoClosed ? <small className="hold-entry">{fill(messages.monitor.autoClosedHint, { minutes: format.number(report.allottedMinutes * AUTO_CLOSE_TIMES) })}</small> : null}
              </dd>
            </div>
          ) : null}
          <div><dt>{copy.facts.beforePhotos}</dt><dd>{format.number(report.photoCounts?.before ?? report.beforePhotoUrls.length)}</dd></div>
          <div><dt>{copy.facts.afterPhotos}</dt><dd>{format.number(report.photoCounts?.after ?? report.afterPhotoUrls.length)}</dd></div>
          <div><dt>{copy.facts.participants}</dt><dd>{participantNames(report, messages.monitor.work.carWashChip).length > 0 ? new Intl.ListFormat(locale).format(participantNames(report, messages.monitor.work.carWashChip)) : "—"}</dd></div>
          <div><dt>{copy.facts.completedAt}</dt><dd>{format.dateTime(report.completedAt)}</dd></div>
          <div><dt>{copy.facts.submittedAt}</dt><dd>{format.ago(report.createdAt, now)}</dd></div>
        </dl>
        <TaskDescription label={work.fields.description} text={report.taskType ? tx(report.title) : null} voiceUrl={report.voiceUrl} voiceGone={report.voiceGone} messages={messages} />
        {report.readings?.before || report.readings?.after ? (
          <div className="fleet-note-box">
            <b>{work.readings.title}</b>
            <dl className="info-grid">
              {(["before", "after"] as const).flatMap((phase) => readingsAsked(report.readingRule, phase).map(({ key, name }) => {
                const value = report.readings?.[phase]?.[key];
                return value === undefined ? null : (
                  <div key={`${phase}-${key}`}><dt>{fill(work.readings[phase], { reading: name === null ? work.readings.names[key as keyof typeof work.readings.names] : tx(name) })}</dt><dd>{isFuelLevel(value) ? work.inspection.fuelLevels[value] : format.number(value)}</dd></div>
                );
              }))}
            </dl>
          </div>
        ) : null}
        {report.inspection ? (
          <div className="fleet-note-box">
            <b>{work.inspection.title}</b>
            <dl className="info-grid">
              <div><dt>{work.inspection.odometer}</dt><dd>{format.number(report.inspection.odometerKm)}</dd></div>
              <div><dt>{work.inspection.fuel}</dt><dd>{work.inspection.fuelLevels[report.inspection.fuelLevel]}</dd></div>
              {CONDITION_ITEMS.map((item) => (
                <div key={item}><dt>{work.inspection.items[item]}</dt><dd>{report.inspection?.condition[item] === "issue" ? work.inspection.issue : work.inspection.ok}</dd></div>
              ))}
            </dl>
            {report.inspection.damageNotes ? <p><b>{work.inspection.damageNotes}:</b> {tx(report.inspection.damageNotes)}</p> : null}
          </div>
        ) : null}
        <TaskDescription label={copy.workerNotes} text={tx(report.notes)} voiceUrl={report.notesVoiceUrl} voiceGone={report.notesVoiceGone} messages={messages} />
        {decided ? (
          <div className="fleet-note-box">
            <b>{fill(copy.decidedBy, { decision: work.statuses[report.status], name: report.reviewedBy ?? "—", time: format.dateTime(report.reviewedAt) })}</b>
            {report.followupRating !== null ? <p>{fill(copy.reviewRatingValue, { value: format.number(report.followupRating) })}</p> : null}
            {report.followupStars !== null ? <p>{fill(copy.reviewStarsValue, { value: format.number(report.followupStars) })}</p> : null}
            {report.reviewNote ? <p>{tx(report.reviewNote)}</p> : null}
          </div>
        ) : null}
        {children}
      </div>
    </>
  );
}

/** "Waiting for parts · 15 min · Approved by …" for one hold or request. */
function holdLine(hold: HoldSummary["entries"][number], messages: Messages, format: ReturnType<typeof formatters>, tx: ContentText): string {
  const copy = messages.operations.hold;
  const decision = hold.status === "requested" ? copy.pending : hold.status === "cancelled" ? copy.cancelledEntry
    : hold.decidedBy ? fill(hold.status === "rejected" ? copy.rejectedBy : copy.approvedBy, { name: hold.decidedBy }) : null;
  return [format.dateTime(hold.at), tx(hold.reason), hold.openEnded ? copy.openEnded : null, hold.minutes === null ? null : fill(messages.monitor.durationValue, { minutes: format.number(hold.minutes) }), decision].filter(Boolean).join(" · ");
}
