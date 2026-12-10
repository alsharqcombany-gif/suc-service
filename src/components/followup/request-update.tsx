"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { requestCardUpdateAction } from "@/features/monitor/actions";
import { canRequestUpdate, type EscalationState } from "@/features/monitor/escalation";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  cardId: string;
  stage: string;
  escalation: EscalationState;
}>;

/**
 * Follow-up "Request update" on a maintenance card, with where the card stands
 * in the escalation (late supervisor → Follow-up request → supervisor response
 * → Admin). The server re-checks permission, state, and duplicates.
 */
export function RequestUpdate({ locale, messages, cardId, stage, escalation }: Props) {
  const copy = messages.monitor.requestUpdate;
  const format = formatters(locale);
  const router = useRouter();
  const noteId = useId();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [feedback, setFeedback] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const status = escalation.status === "awaiting_followup"
    ? fill(copy.awaitingFollowup, { late: format.dateTime(escalation.lateSince), deadline: format.dateTime(escalation.deadline) })
    : escalation.status === "awaiting_supervisor"
      ? fill(copy.awaitingSupervisor, { requested: format.dateTime(escalation.requestedAt), deadline: format.dateTime(escalation.deadline) })
      : escalation.status === "escalated"
        ? fill(copy.escalated, { since: format.dateTime(escalation.since) })
        : null;
  const allowed = canRequestUpdate(escalation, stage);

  function send() {
    setFeedback(null);
    startTransition(async () => {
      const result = await requestCardUpdateAction(cardId, note).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (result.ok) {
        setOpen(false);
        setNote("");
        setFeedback({ tone: "success", text: copy.sent });
        router.refresh();
      } else {
        setFeedback({ tone: "danger", text: copy.errors[result.error] });
      }
    });
  }

  if (!allowed && !status && !feedback) return null;

  return (
    <div className="request-update">
      {status ? <p className={`request-update-status ${escalation.status === "escalated" ? "tone-danger" : "tone-warning"}`} role="status">{status}</p> : null}
      {feedback ? <p className={`request-update-status tone-${feedback.tone}`} role={feedback.tone === "danger" ? "alert" : "status"}>{feedback.text}</p> : null}
      {allowed && !open ? (
        <button type="button" className="btn primary" onClick={() => { setOpen(true); setFeedback(null); }}>{copy.button}</button>
      ) : null}
      {allowed && open ? (
        <form className="request-update-form" onSubmit={(event) => { event.preventDefault(); send(); }} aria-label={copy.title}>
          <label htmlFor={noteId}>{copy.noteLabel}</label>
          <textarea id={noteId} rows={3} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} disabled={pending} />
          <div className="request-update-actions">
            <button type="submit" className="btn primary" disabled={pending}>{copy.send}</button>
            <button type="button" className="btn" disabled={pending} onClick={() => setOpen(false)}>{copy.cancel}</button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
