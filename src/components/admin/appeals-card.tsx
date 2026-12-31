"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "@/components/offline/router";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, CheckIcon, WarningIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { Card } from "@/components/layout/card";
import { useFocusTarget } from "@/components/layout/focus-target";
import { DASHBOARD_PAGE_SIZE, LoadMoreButton, useLoadMore } from "@/components/layout/load-more";
import { refreshNavBadges } from "@/components/layout/nav-badges";
import { useViewOnly } from "@/components/layout/view-only";
import { decideWorkAppeal } from "@/features/appeals/actions";
import { APPEAL_NOTE_MAX, APPEAL_NOTE_MIN, type AppealAction, type OpenAppeal } from "@/features/appeals/model";
import { taskTypeName } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

/**
 * Workers' re-evaluation requests ("appeals" in the code and database), in their tab of the Admin's Excellence page
 * (user request 2026-12-23); a notification opens its request here (`?appeal=`). `appeals` null: they could
 * not be loaded.
 */
export function AppealsCard({ locale, messages, appeals }: Readonly<{ locale: Locale; messages: Messages; appeals: OpenAppeal[] | null }>) {
  const tx = useContentText();
  const copy = messages.appeals;
  const format = formatters(locale);
  const router = useRouter();
  const toast = useToast();
  const viewOnly = useViewOnly();
  const [deciding, setDeciding] = useState<OpenAppeal | null>(null);
  const [action, setAction] = useState<AppealAction>("keep");
  const [status, setStatus] = useState<"approved" | "rejected">("approved");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const rows = appeals ?? [];
  const focusId = useFocusTarget("appeal", rows);
  const list = useLoadMore(rows, DASHBOARD_PAGE_SIZE, null, focusId ? rows.findIndex((row) => row.id === focusId) : -1);

  function open(appeal: OpenAppeal) {
    setError(null);
    setAction("keep");
    // Changing a rejection most often approves it; an approval, its points or stars.
    setStatus("approved");
    setDeciding(appeal);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!deciding || pending) return;
    const form = new FormData(event.currentTarget);
    const approved = action === "modify" && status === "approved";
    const input = {
      action, note: form.get("note"),
      status: action === "modify" ? status : undefined,
      points: approved ? form.get("points") : undefined,
      stars: approved ? form.get("stars") : undefined,
    };
    const appeal = deciding;
    startTransition(async () => {
      const result = await decideWorkAppeal(appeal.id, input).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(copy.errors[result.error]);
      setError(null);
      setDeciding(null);
      toast.show(copy.decide.decided);
      refreshNavBadges();
      router.refresh();
    });
  }

  const evaluation = (appeal: OpenAppeal) => [
    fill(appeal.appealedStatus === "rejected" ? copy.queue.rejected : copy.queue.approved, { name: appeal.reviewedBy ?? "—", time: format.dateTime(appeal.appealedReviewedAt) }),
    appeal.appealedStatus === "approved" ? fill(copy.queue.scores, { points: appeal.appealedPoints === null ? "—" : format.number(appeal.appealedPoints), stars: appeal.appealedStars === null ? "—" : format.number(appeal.appealedStars) }) : null,
  ].filter(Boolean).join(" · ");

  return (
    <>
      <Card span compact titleId="appeals-title" aria-labelledby="appeals-title"
        title={<>{copy.queue.open}{rows.length > 0 ? <>{" "}<span className="status tone-warning no-dot">{format.number(rows.length)}</span></> : null}</>}>
        {appeals === null ? <p className="notice tone-warning" role="status">{copy.queue.loadError}</p> : null}
        {appeals !== null && rows.length === 0 ? <div className="empty-state centered"><strong>{copy.queue.empty}</strong><p>{copy.queue.emptyHint}</p></div> : null}
        <ul className="admin-escalation-list" id="appeals-list">
          {list.visible.map((appeal) => (
            <li key={appeal.id} data-focus={`appeal:${appeal.id}`} className={appeal.id === focusId ? "is-focused" : undefined}>
              <div>
                <strong><bdi>{appeal.worker}</bdi></strong>
                <small>{[appeal.taskType ? tx(taskTypeName(appeal.taskType, appeal.taskTypeNames, locale, messages.monitor.taskTypes)) : null, tx(appeal.taskTitle), appeal.vehicle, tx(appeal.branch)].filter(Boolean).join(" · ")}</small>
                <small>{evaluation(appeal)}</small>
                {appeal.reviewNote ? <small dir="auto">{fill(copy.queue.reviewNote, { note: tx(appeal.reviewNote) })}</small> : null}
                <span dir="auto">{fill(copy.reasonLine, { reason: tx(appeal.reason) })}</span>
                {appeal.credited.length > 1 ? <small>{fill(copy.queue.credited, { names: new Intl.ListFormat(locale).format(appeal.credited) })}</small> : null}
                <small>{fill(copy.queue.appealedAt, { time: format.dateTime(appeal.createdAt) })}</small>
              </div>
              {viewOnly ? null : (
                <span className="assignment-actions">
                  <button type="button" className="btn compact primary" onClick={() => open(appeal)} disabled={pending}>{copy.queue.decide}</button>
                </span>
              )}
            </li>
          ))}
        </ul>
        {list.hasMore ? <LoadMoreButton messages={messages} onClick={list.more} fit={list.fit} shown={format.number(list.visible.length)} total={format.number(list.total)} controls="appeals-list" /> : null}
      </Card>
      {deciding ? (
        <FleetModal open onClose={() => { if (!pending) setDeciding(null); }} titleId="appeal-decide-title" title={copy.decide.title} description={copy.decide.description} busy={pending} icon={<WarningIcon />}>
          <form className="fleet-form" onSubmit={submit} aria-busy={pending || undefined}>
            <fieldset className="fleet-fieldset" disabled={pending}>
              <p className="field-hint"><bdi>{deciding.worker}</bdi> · {evaluation(deciding)}</p>
              <p className="field-hint" dir="auto">{fill(copy.reasonLine, { reason: tx(deciding.reason) })}</p>
              {deciding.credited.length > 1 ? <p className="field-hint">{copy.sharedHint}</p> : null}
              <div className="field" role="radiogroup" aria-labelledby="appeal-action-label">
                <span className="field-label" id="appeal-action-label">{copy.decide.action} <span className="required">*</span></span>
                {([["keep", copy.decide.keep, copy.decide.keepHint], ["modify", copy.decide.modify, copy.decide.modifyHint], ["reopen", copy.decide.reopen, copy.decide.reopenHint]] as const).map(([value, label, hint]) => (
                  <label key={value} className="branch-evaluation-toggle">
                    <input type="radio" name="action" checked={action === value} onChange={() => setAction(value)} />
                    <span><strong>{label}</strong><small>{hint}</small></span>
                  </label>
                ))}
              </div>
              {action === "modify" ? (
                <>
                  <label className="field">
                    <span className="field-label">{copy.decide.status} <span className="required">*</span></span>
                    <select className="select" value={status} onChange={(event) => setStatus(event.currentTarget.value === "rejected" ? "rejected" : "approved")}>
                      <option value="approved">{messages.monitor.work.statuses.approved}</option>
                      <option value="rejected">{messages.monitor.work.statuses.rejected}</option>
                    </select>
                  </label>
                  {status === "approved" ? (
                    <>
                      <label className="field">
                        <span className="field-label">{copy.decide.points}</span>
                        <input className="input" name="points" type="number" inputMode="numeric" min={0} max={10} step={1} />
                      </label>
                      <label className="field">
                        <span className="field-label">{copy.decide.stars}</span>
                        <input className="input" name="stars" type="number" inputMode="numeric" min={1} max={10} step={1} />
                      </label>
                    </>
                  ) : null}
                </>
              ) : null}
              <label className="field">
                <span className="field-label">{copy.decide.note} <span className="required">*</span></span>
                <textarea className="textarea" name="note" rows={3} required minLength={APPEAL_NOTE_MIN} maxLength={APPEAL_NOTE_MAX} dir="auto" aria-invalid={error ? true : undefined} />
              </label>
              {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
              <ModalActions>
                <button className="btn primary" type="submit" aria-busy={pending || undefined}><CheckIcon />{pending ? copy.decide.saving : copy.decide.save}</button>
                <button className="btn secondary" type="button" onClick={() => setDeciding(null)}><CancelIcon />{copy.decide.cancel}</button>
              </ModalActions>
            </fieldset>
          </form>
        </FleetModal>
      ) : null}
      {toast.node}
    </>
  );
}
