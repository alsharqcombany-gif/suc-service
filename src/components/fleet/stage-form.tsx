"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { changeCardStage } from "@/features/maintenance/actions";
import { allowedTransitions, cardCode, HOLD_REASONS, TRANSIT_STAGES, type HoldReason, type Stage } from "@/features/maintenance/model";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import type { FleetMessages } from "@/i18n/types";
import { fill } from "./format";
import { useOffline } from "@/components/offline/offline-provider";
import { useCardRecord } from "@/components/offline/use-local";
import { ModalActions } from "./modal";
import { CancelIcon, CheckIcon } from "./modal-icons";

type CardRef = Readonly<{ id: string; plate: string; number: number; stage: Stage; holdResumeStage: Stage | null; updatedAt: string }>;

type Props = Readonly<{
  card: CardRef;
  copy: FleetMessages;
  onDone: (message: string) => void;
  onCancel?: () => void;
}>;

/** Moves a card to an allowed next stage (or on hold with a reason). Shared by the quick dialog and the detail page. */
export function StageForm({ card, copy, onDone, onCancel }: Props) {
  const id = useId();
  const options = allowedTransitions(card.stage, card.holdResumeStage);
  const [next, setNext] = useState<Stage | "">(options[0] ?? "");
  const [reason, setReason] = useState<HoldReason | "">("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const access = useFieldAccess();
  const form = copy.stageForm;
  const offline = useOffline();
  const record = useCardRecord();

  if (options.length === 0) return <p className="notice">{form.closedNote}</p>;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    // A transit stage opens a trip for whoever moves the card: like every trip, it needs Location
    // and Camera first (user decision 2026-12-22).
    const opensTrip = next !== "" && TRANSIT_STAGES.includes(next);
    // The server opens that trip itself and follows it from then on: it cannot wait on the device.
    if (opensTrip && record && offline && !offline.state.online) return setError(`${offline.copy.live.title}. ${offline.copy.live.text}`);
    if (opensTrip) {
      setError(null);
      const ready = await access?.prepareTrip();
      if (!ready) return setError(copy.cardErrors.failed);
      if (!ready.ok) return setError(ready.message);
    }
    const input = { next, holdReason: data.get("holdReason") ?? "", holdNote: data.get("holdNote") ?? "", note: data.get("note") ?? "" };
    startTransition(async () => {
      if (record && offline && !opensTrip) {
        const sent = await record(card, "card.stage", { input });
        if (!sent.ok) return setError(sent.message ?? copy.cardErrors[(sent.error in copy.cardErrors ? sent.error : "failed") as keyof typeof copy.cardErrors]);
        setError(null);
        return onDone(sent.saved ? offline.copy.saved.toast : fill(form.updated, { code: cardCode(card.number) }));
      }
      const result = await changeCardStage(card.id, { ...input, updatedAt: card.updatedAt }).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (result.ok) {
        setError(null);
        if (opensTrip) access?.setTripActive(true);
        onDone(fill(form.updated, { code: cardCode(card.number) }));
      } else {
        if (opensTrip) access?.cancelTripStart();
        setError(copy.cardErrors[result.error]);
      }
    });
  }

  return (
    <form className="form-stack flush fleet-stage-form" onSubmit={(event) => void submit(event)} aria-busy={pending || undefined}>
      <label className="field">
        <span className="field-label">{form.next}</span>
        <select className="select" name="next" value={next} onChange={(event) => setNext(event.currentTarget.value as Stage)} required>
          {options.map((stage) => <option key={stage} value={stage}>{copy.stages[stage]}</option>)}
        </select>
      </label>
      {next === "on_hold" ? (
        <>
          <label className="field">
            <span className="field-label">{form.holdReason} <span className="required">*</span></span>
            <select className="select" name="holdReason" value={reason} onChange={(event) => setReason(event.currentTarget.value as HoldReason)} required>
              <option value="" disabled>{form.chooseReason}</option>
              {HOLD_REASONS.map((value) => <option key={value} value={value}>{copy.holdReasons[value]}</option>)}
            </select>
          </label>
          {reason === "other" ? (
            <label className="field">
              <span className="field-label">{form.holdNote} <span className="required">*</span></span>
              <input className="input" name="holdNote" placeholder={form.holdNotePlaceholder} minLength={2} maxLength={300} required />
            </label>
          ) : null}
        </>
      ) : null}
      <label className="field">
        <span className="field-label">{form.note}</span>
        <textarea className="textarea" name="note" rows={2} maxLength={1000} placeholder={form.notePlaceholder} />
      </label>
      {next === "to_workshop" || next === "returning" ? <p className="notice tone-info">{form.autoTripNote}</p> : null}
      {next === "closed" ? <p className="notice tone-info" id={`${id}-close`}>{form.closeRequirements}</p> : null}
      {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
      <ModalActions className="modal-actions">
        <button className="btn primary" type="submit" disabled={pending || !next || access?.locating} aria-busy={pending || access?.locating || undefined}><CheckIcon />{pending ? copy.common.saving : form.submit}</button>
        {onCancel ? <button className="btn secondary" type="button" onClick={onCancel} disabled={pending}><CancelIcon />{copy.common.cancel}</button> : null}
      </ModalActions>
    </form>
  );
}
