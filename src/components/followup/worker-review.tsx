"use client";

import { inBothLanguages } from "@/features/translation/model";
import type { ContentText } from "@/features/translation/model";
import { VoiceNote } from "@/components/media/voice-note";
import { Avatar } from "@/components/people/avatar";
import type { HoldSummary } from "@/features/work/holds";
import Link from "next/link";
import { Fragment, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { BanIcon, CancelIcon, CheckIcon, WarningIcon } from "@/components/fleet/modal-icons";
import { InputWithUnit } from "@/components/fleet/form-layout";
import { StarRatingInput } from "@/components/fleet/star-rating-input";
import type { FollowupInputs } from "@/features/excellence/evaluation";
import { useToast } from "@/components/fleet/toast";
import { loadMoreReviewReports, reviewWorkReport } from "@/features/work/actions";
import { CONDITION_ITEMS, finishedOnTime, isFuelLevel, participantNames, readingsAsked, REVIEW_NOTE_MAX, REVIEW_POINTS_MAX, REVIEW_STARS_MAX, reviewCursor, sortForReview, sortWorkers, taskTime, taskTypeName, type WorkDecision, type WorkerSummary, type WorkReport, type WorkStatus } from "@/features/work/model";
import type { WorkerReports } from "@/features/work/server";
import type { Locale } from "@/i18n/config";
import { PhotoPreview } from "@/components/media/photo-preview";
import { TaskDescription } from "@/components/worker/task-description";
import type { Messages } from "@/i18n/types";
import { useViewOnly } from "@/components/layout/view-only";
import { refreshNavBadges } from "@/components/layout/nav-badges";
import { BackLink } from "@/components/layout/back-link";
import { Card } from "@/components/layout/card";
import { LoadMoreButton, REGISTER_PAGE_SIZE, useLoadMore, usePagedList } from "@/components/layout/load-more";
import { useContentText } from "@/components/i18n/content-text";

const STATUS_TONE: Readonly<Record<WorkStatus, string>> = { in_progress: "tone-info", pending: "tone-warning", approved: "tone-success", rejected: "tone-danger", recorded: "tone-success", cancelled: "tone-neutral" };

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part.charAt(0)).join(" ") || "?";
}

/**
 * Worker directory: each Worker with the review status, the latest submitted task and the latest decision.
 * A full-width register (UI review 2026-12-22): it was a capped list card showing names only, alphabetically,
 * scrolling 133 rows inside 640px with the rest of the screen empty. Now it is a table that the page scrolls,
 * newest activity first, with search, an "awaiting review" filter and "Load more".
 */
export function WorkerDirectory({ locale, messages, workers }: Readonly<{ locale: Locale; messages: Messages; workers: WorkerSummary[] }>) {
  const tx = useContentText();
  const copy = messages.monitor.review;
  const columns = copy.directoryColumns;
  const format = formatters(locale);
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [onlyPending, setOnlyPending] = useState(false);
  const sorted = useMemo(() => sortWorkers(workers, locale), [workers, locale]);
  const list = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase(locale);
    return sorted.filter((worker) => (!onlyPending || worker.pending > 0)
      && (!needle || `${worker.name} ${inBothLanguages(worker.branch, tx)}`.toLocaleLowerCase(locale).includes(needle)));
  }, [sorted, query, onlyPending, locale, tx]);
  const page = useLoadMore(list, REGISTER_PAGE_SIZE, `${query}|${onlyPending}`);
  const pendingWorkers = workers.filter((worker) => worker.pending > 0).length;
  return (
    <>
      <DashboardHeader title={copy.title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />
      <Card as="article" kind="page" span headClassName="fleet-register-head" title={copy.directoryTitle}
        description={fill(copy.directoryShown, { shown: format.number(list.length), total: format.number(workers.length) })} descriptionLive
        actions={workers.length > 0 ? (
          <div className="fleet-head-tools">
            <select className={`select${onlyPending ? " is-filtered" : ""}`} aria-label={columns.status} value={onlyPending ? "pending" : ""} onChange={(event) => setOnlyPending(event.currentTarget.value === "pending")}>
              <option value="">{copy.directoryFilters.all}</option>
              <option value="pending">{copy.directoryFilters.pending} ({format.number(pendingWorkers)})</option>
            </select>
            <label className="search-control">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
              <span className="sr-only">{copy.directorySearch}</span>
              <input type="search" value={query} placeholder={copy.directorySearch} onChange={(event) => setQuery(event.currentTarget.value)} autoComplete="off" />
            </label>
          </div>
        ) : undefined}>{workers.length === 0 ? (
          <div className="empty-state centered"><strong>{copy.emptyWorkers}</strong></div>
        ) : list.length === 0 ? (
          <div className="empty-state centered"><strong>{copy.directoryNoMatches}</strong></div>
        ) : (
          <>
            <div className="table-scroll table-cards">
              <table className="worker-directory-table" style={{ ["--table-min-width" as string]: "860px" }}>
                <thead>
                  <tr>
                    <th scope="col">{columns.worker}</th>
                    <th scope="col">{columns.status}</th>
                    <th scope="col">{columns.lastSubmitted}</th>
                    <th scope="col">{columns.lastReviewed}</th>
                    <th scope="col"><span className="sr-only">{copy.viewWork}</span></th>
                  </tr>
                </thead>
                <tbody id="worker-directory-rows">
                  {page.visible.map((worker) => {
                    const href = `/worker-evaluation/${worker.id}`;
                    return (
                      <tr key={worker.id} className="is-clickable" onClick={() => router.push(href)}>
                        <td>
                          <span className="excellence-person">
                            <Avatar className="avatar sm" url={worker.avatarUrl} fallback={initials(worker.name)} />
                            <span className="cell-primary">
                              <Link href={href} onClick={(event) => event.stopPropagation()}><strong>{worker.name}</strong></Link>
                              <small>{tx(worker.branch) ?? "—"}</small>
                            </span>
                          </span>
                        </td>
                        <td data-label={columns.status}>
                          <span className={`status sm ${worker.pending > 0 ? "tone-warning" : worker.total > 0 ? "tone-success" : "tone-neutral"}`}>
                            {worker.pending > 0
                              ? fill(copy.pendingCount, { count: format.number(worker.pending) })
                              : worker.total > 0 ? fill(copy.allReviewed, { count: format.number(worker.total) }) : copy.noneRecorded}
                          </span>
                        </td>
                        <td data-label={columns.lastSubmitted}>{worker.lastSubmittedAt ? format.dateTime(worker.lastSubmittedAt) : <span className="cell-muted">—</span>}</td>
                        <td data-label={columns.lastReviewed}>{worker.lastReviewedAt ? format.dateTime(worker.lastReviewedAt) : <span className="cell-muted">{worker.total > 0 ? copy.notReviewedYet : "—"}</span>}</td>
                        <td className="cell-action"><span className="text-link" aria-hidden="true">{copy.viewWork}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {page.hasMore ? <LoadMoreButton messages={messages} onClick={page.more} shown={format.number(page.visible.length)} total={format.number(page.total)} controls="worker-directory-rows" /> : null}
          </>
        )}</Card>
    </>
  );
}

type Pending = Readonly<{ report: WorkReport; decision: WorkDecision }>;

/** One Worker's jobs: photo, facts, and a one-time approve/reject decision with an optional note. */
export function WorkerJobs({ locale, messages, data, inputs, generatedAt }: Readonly<{ locale: Locale; messages: Messages; data: WorkerReports; inputs: Readonly<Record<string, FollowupInputs>>; generatedAt: string }>) {
  const tx = useContentText();
  // Viewing another account: no approve or reject (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  const copy = messages.monitor.review;
  const work = messages.monitor.work;
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const now = Date.parse(generatedAt);
  // Tasks awaiting review first, then the decided ones, a batch at a time (2026-12-24).
  const [laterInputs, setLaterInputs] = useState<Readonly<Record<string, FollowupInputs>>>({});
  const list = usePagedList({
    initial: data.reports, initialHasMore: data.hasMore, initialTotal: data.worker.total,
    fetchPage: async (after: WorkReport | null) => {
      if (!after) return { ok: false };
      const page = await loadMoreReviewReports(data.worker.id, reviewCursor(after));
      if (page.ok) setLaterInputs((current) => ({ ...current, ...page.inputs }));
      return page;
    },
  });
  const inputsOf = (id: string): FollowupInputs | undefined => inputs[id] ?? laterInputs[id];
  const reports = sortForReview(list.items);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => Object.fromEntries(reports.map((report) => [report.id, report.status !== "pending"])));
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [ratings, setRatings] = useState<Record<string, number | null>>({});
  const [stars, setStars] = useState<Record<string, number | null>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<Pending | null>(null);
  const [pending, startTransition] = useTransition();

  function decide() {
    if (!confirm) return;
    const { report, decision } = confirm;
    startTransition(async () => {
      const result = await reviewWorkReport(report.id, decision, notes[report.id] ?? "", decision === "approved" ? ratings[report.id] ?? null : null, decision === "approved" ? stars[report.id] ?? null : null).catch(() => ({ ok: false as const, error: "failed" as const }));
      setConfirm(null);
      if (!result.ok) {
        setErrors((current) => ({ ...current, [report.id]: copy.errors[result.error] }));
        if (result.error === "alreadyReviewed") { refreshNavBadges(); router.refresh(); }
        return;
      }
      setErrors((current) => ({ ...current, [report.id]: "" }));
      toast.show(fill(copy.decided, { decision: copy.statuses[decision] }));
      // The sidebar's "awaiting review" badge goes down at once.
      refreshNavBadges();
      router.refresh();
    });
  }

  return (
    <>
      <section className="page-heading fleet-detail-head" aria-labelledby="worker-jobs-title">
        <div>
          <BackLink href="/worker-evaluation" label={copy.back} backLabel={messages.common.back} />
          <div className="person-heading">
            <Avatar className="avatar lg" url={data.worker.avatarUrl} fallback={initials(data.worker.name)} />
            <div>
              <h1 id="worker-jobs-title">{fill(copy.jobsTitle, { name: data.worker.name })}</h1>
              <p>{[tx(data.worker.branch), fill(copy.pendingCount, { count: format.number(data.worker.pending) })].filter(Boolean).join(" · ")}</p>
            </div>
          </div>
        </div>
      </section>

      {reports.length === 0 ? (
        <Card as="article" span><div className="empty-state centered"><strong>{copy.noJobs}</strong></div></Card>
      ) : (
        <div className="worker-task-stack" id="worker-job-list">
          {reports.map((report) => {
            const decided = report.status !== "pending";
            const isCollapsed = collapsed[report.id] ?? decided;
            const bodyId = `worker-job-${report.id}`;
            return (
              <Card as="article" kind="content" className="worker-task-card" key={report.id}><header className="worker-task-card-head">
                  <div>
                    <h2>{report.taskType ? tx(taskTypeName(report.taskType, report.taskTypeNames, locale, messages.monitor.taskTypes)) : tx(report.title) ?? work.voiceDescription}</h2>
                    {/* When it happened and when it was decided, visible while the task is collapsed (UI review 2026-12-22); the
                        worker's name is the page title already. */}
                    <small>{[report.vehicle, format.dateTime(taskTime(report)), decided && report.reviewedAt ? `${work.statuses[report.status]} · ${format.dateTime(report.reviewedAt)}` : null].filter(Boolean).join(" · ")}</small>
                  </div>
                  <div className="worker-task-card-controls">
                    {/* Sent back by the Admin after a Worker's appeal (2026-12-22): reviewed again. */}
                    {report.reopenedCount ? <span className="status sm tone-info no-dot">{messages.appeals.reopened}</span> : null}
                    <span className={`status sm ${STATUS_TONE[report.status]}`}>{work.statuses[report.status]}</span>
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-expanded={!isCollapsed}
                      aria-controls={bodyId}
                      aria-label={isCollapsed ? copy.expand : copy.collapse}
                      title={isCollapsed ? copy.expand : copy.collapse}
                      onClick={() => setCollapsed((current) => ({ ...current, [report.id]: !isCollapsed }))}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={isCollapsed ? "m6 9 6 6 6-6" : "m6 15 6-6 6 6"} /></svg>
                    </button>
                  </div>
                </header><div className="worker-task-card-body" id={bodyId} hidden={isCollapsed}>
                  {report.beforePhotoUrls.length + report.afterPhotoUrls.length > 0 ? (
                    <div className="worker-task-photo-sides">
                      {([["before", report.beforePhotoUrls, copy.facts.beforePhotos], ["after", report.afterPhotoUrls, copy.facts.afterPhotos]] as const).map(([phase, urls, label]) => urls.length > 0 ? (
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
                    ) : viewOnly ? null : (
                      <div data-fills style={{ display: "contents" }}>
                        {/* Points and/or stars only when an active evaluation covering this task's Workers uses them (user decision 2026-12-19). */}
                        {inputsOf(report.id)?.points ? <label className="field">
                          <span className="field-label">{copy.reviewRating}</span>
                          <InputWithUnit unit={copy.reviewPointsUnit}>
                            <input className="input" type="number" inputMode="numeric" min={0} max={REVIEW_POINTS_MAX} step={1} required
                              value={ratings[report.id] ?? ""} disabled={pending} aria-describedby={`worker-rating-hint-${report.id}`}
                              onChange={(event) => { const raw = event.currentTarget.value; setRatings((current) => ({ ...current, [report.id]: raw === "" ? null : Number(raw) })); }} />
                          </InputWithUnit>
                          <small className="field-hint" id={`worker-rating-hint-${report.id}`}>{copy.reviewRatingHint}</small>
                        </label> : null}
                        {inputsOf(report.id)?.stars ? (
                          <div className="field">
                            <span className="field-label" id={`worker-stars-${report.id}`}>{copy.reviewStars}</span>
                            <StarRatingInput
                              value={stars[report.id] ?? null}
                              labelledBy={`worker-stars-${report.id}`}
                              starLabel={(value) => fill(copy.reviewStarsStar, { value: format.number(value) })}
                              onChange={(value) => setStars((current) => ({ ...current, [report.id]: value }))}
                              max={REVIEW_STARS_MAX}
                              clearable
                              disabled={pending}
                            />
                            <small className="field-hint">{copy.reviewStarsHint}</small>
                          </div>
                        ) : null}
                        <label className="field">
                          <span className="field-label">{copy.reviewNote}</span>
                          <textarea
                            className="textarea"
                            rows={2}
                            maxLength={REVIEW_NOTE_MAX}
                            placeholder={copy.reviewNotePlaceholder}
                            value={notes[report.id] ?? ""}
                            onChange={(event) => { const value = event.currentTarget.value; setNotes((current) => ({ ...current, [report.id]: value })); }}
                          />
                        </label>
                        <div className="form-actions">
                          <button type="button" className="btn primary" disabled={pending} onClick={() => {
                            const points = ratings[report.id];
                            if (inputsOf(report.id)?.points && (points === undefined || points === null || !Number.isInteger(points) || points < 0 || points > REVIEW_POINTS_MAX)) {
                              setErrors((current) => ({ ...current, [report.id]: copy.errors.pointsRequired }));
                              return;
                            }
                            if (inputsOf(report.id)?.stars && !stars[report.id]) {
                              setErrors((current) => ({ ...current, [report.id]: copy.errors.starsRequired }));
                              return;
                            }
                            setErrors((current) => ({ ...current, [report.id]: "" }));
                            setConfirm({ report, decision: "approved" });
                          }}>{copy.approve}</button>
                          <button type="button" className="btn danger" disabled={pending} onClick={() => setConfirm({ report, decision: "rejected" })}>{copy.reject}</button>
                        </div>
                      </div>
                    )}
                    {errors[report.id] ? <p className="notice tone-danger" role="alert">{errors[report.id]}</p> : null}
                  </div>
                </div></Card>
            );
          })}
        </div>
      )}
      {list.hasMore ? <LoadMoreButton messages={messages} onClick={list.more} pending={list.pending} failed={list.failed} shown={format.number(reports.length)} total={format.number(data.worker.total)} controls="worker-job-list" /> : null}

      <FleetModal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        titleId="worker-confirm-title"
        title={copy.confirmTitle}
        description={confirm?.decision === "rejected" ? copy.confirmReject : copy.confirmApprove}
        busy={pending}
        icon={confirm?.decision === "rejected" ? <WarningIcon /> : <CheckIcon />}
        tone={confirm?.decision === "rejected" ? "danger" : "brand"}
        className="confirm"
      >
        <ModalActions>
          <button type="button" className={`btn ${confirm?.decision === "rejected" ? "danger" : "primary"}`} onClick={decide} disabled={pending} aria-busy={pending || undefined}>{confirm?.decision === "rejected" ? <BanIcon /> : <CheckIcon />}{copy.confirmYes}</button>
          <button type="button" className="btn secondary" onClick={() => setConfirm(null)} disabled={pending}><CancelIcon />{copy.confirmNo}</button>
        </ModalActions>
      </FleetModal>
      {toast.node}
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
