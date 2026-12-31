"use client";

import { WaitingHere } from "@/components/offline/waiting-here";
import { isLater, nowOrLater } from "@/features/offline/client/later";
import { useRouter } from "@/components/offline/router";
import { useId, useState, useTransition } from "react";
import { requestCardUpdateAction } from "@/features/monitor/actions";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useViewOnly } from "@/components/layout/view-only";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  cardId: string;
  stage: string;
}>;

/**
 * Follow-up "Request update" on a maintenance card: a logged request to the
 * supervisor (card history, supervisor notification). Escalation itself is the
 * delay monitor's (see the card's delay panel). The server re-checks
 * permission, state, and duplicates.
 */
export function RequestUpdate({ messages, cardId, stage }: Props) {
  const copy = messages.monitor.requestUpdate;
  const router = useRouter();
  const noteId = useId();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [feedback, setFeedback] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  // Viewing another account: no request (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  const allowed = stage !== "closed" && !viewOnly;

  function send() {
    setFeedback(null);
    startTransition(async () => {
      const result = await nowOrLater({ action: "cards.requestUpdate", args: [cardId, note], entityId: cardId, label: note }, () => requestCardUpdateAction(cardId, note)).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (result.ok) {
        setOpen(false);
        setNote("");
        if (isLater(result)) return;
        setFeedback({ tone: "success", text: copy.sent });
        router.refresh();
      } else {
        setFeedback({ tone: "danger", text: copy.errors[result.error] });
      }
    });
  }

  if (!allowed && !feedback) return null;

  return (
    <div className="request-update">
      <WaitingHere actions={["cards.requestUpdate"]} of={(op) => op.entityId === cardId} />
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
