"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { actOnDelayAction, type DelayActionResult } from "@/features/delays/actions";
import type { Delay } from "@/features/delays/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { LEVEL_TONE } from "./card-delay-panel";

type Action = "reason" | "note" | "resolve";

/**
 * Open road incidents (2026-12-13): the traveler records the reason;
 * Follow-up and the Admin acknowledge, add notes, and resolve (for example an
 * approved stop or route, which is then not raised again). The server checks
 * every action.
 */
export function RoadIncidents({ locale, messages, delays, viewerId, canReview, now }: Readonly<{
  locale: Locale;
  messages: Messages;
  delays: readonly Delay[];
  viewerId: string;
  /** Follow-up / Admin: acknowledge, note and resolve incidents they hear about. */
  canReview: boolean;
  now: number;
}>) {
  const copy = messages.delays;
  const format = formatters(locale);
  const router = useRouter();
  const textId = useId();
  const [pending, startTransition] = useTransition();
  const [form, setForm] = useState<Readonly<{ id: string; action: Action }> | null>(null);
  const [text, setText] = useState("");
  const [feedback, setFeedback] = useState<Readonly<{ tone: "success" | "danger"; text: string }> | null>(null);

  function run(id: string, action: Action | "acknowledge", note: string | null) {
    setFeedback(null);
    startTransition(async () => {
      const result = await actOnDelayAction(id, action, note).catch((): DelayActionResult => ({ ok: false, error: "failed" }));
      if (result.ok) {
        setForm(null);
        setText("");
        setFeedback({ tone: "success", text: copy.panel.saved });
        router.refresh();
      } else {
        setFeedback({ tone: "danger", text: copy.errors[result.error] });
      }
    });
  }

  return (
    <section className="panel span-all" aria-labelledby={`${textId}-title`}>
      <header className="panel-head compact">
        <div className="panel-title">
          <h2 id={`${textId}-title`}>{copy.dashboard.roadTitle}</h2>
          <p>{canReview ? copy.dashboard.roadDescription : copy.dashboard.roadMineDescription}</p>
        </div>
      </header>
      {feedback ? <p className={`request-update-status tone-${feedback.tone}`} role={feedback.tone === "danger" ? "alert" : "status"}>{feedback.text}</p> : null}
      <ul className="admin-escalation-list">
        {delays.map((delay) => {
          const mine = delay.responsibleId === viewerId;
          const review = canReview && !mine;
          const open = form?.id === delay.id ? form : null;
          return (
            <li key={delay.id}>
              <div>
                <strong><bdi>{delay.plate ?? "—"}</bdi> — {copy.types[delay.type]}</strong>
                <small>
                  {[delay.branchName, delay.responsible ? fill(copy.panel.responsible, { name: delay.responsible }) : null, fill(copy.panel.since, { time: format.dateTime(delay.clockFrom) })].filter(Boolean).join(" · ")}
                </small>
                <small>{copy.panel.reason}: {delay.reason ?? copy.panel.noReason}</small>
                {open ? (
                  <form className="request-update-form" aria-label={open.action === "reason" ? copy.panel.recordReason : open.action === "resolve" ? copy.panel.resolve : copy.panel.addNote}
                    onSubmit={(event) => { event.preventDefault(); run(delay.id, open.action, text); }}>
                    <label htmlFor={`${textId}-${delay.id}`}>{open.action === "reason" ? copy.panel.reason : copy.panel.addNote}</label>
                    <textarea id={`${textId}-${delay.id}`} className="input" rows={2} maxLength={500} required={open.action !== "resolve"} value={text}
                      placeholder={open.action === "reason" ? copy.panel.reasonPlaceholder : copy.panel.notePlaceholder} onChange={(event) => setText(event.target.value)} disabled={pending} />
                    <div className="request-update-actions">
                      <button type="submit" className="btn primary" disabled={pending || (open.action !== "resolve" && !text.trim())}>{open.action === "resolve" ? copy.panel.resolve : copy.panel.save}</button>
                      <button type="button" className="btn" disabled={pending} onClick={() => setForm(null)}>{copy.panel.cancel}</button>
                    </div>
                  </form>
                ) : (
                  <div className="request-update-actions">
                    {mine ? <button type="button" className="btn primary" disabled={pending} onClick={() => { setForm({ id: delay.id, action: "reason" }); setText(delay.reason ?? ""); }}>{copy.panel.recordReason}</button> : null}
                    {review && delay.status === "detected" ? <button type="button" className="btn" disabled={pending} onClick={() => run(delay.id, "acknowledge", null)}>{copy.panel.acknowledge}</button> : null}
                    {review ? <button type="button" className="btn" disabled={pending} onClick={() => { setForm({ id: delay.id, action: "note" }); setText(""); }}>{copy.panel.addNote}</button> : null}
                    {review ? <button type="button" className="btn" disabled={pending} onClick={() => { setForm({ id: delay.id, action: "resolve" }); setText(""); }}>{copy.panel.resolve}</button> : null}
                  </div>
                )}
              </div>
              <span className={`status sm ${LEVEL_TONE[delay.level]}`}>
                {fill(copy.dashboard.atLevel, { level: format.number(delay.level), time: format.ago(delay.levelAt, now) })}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
