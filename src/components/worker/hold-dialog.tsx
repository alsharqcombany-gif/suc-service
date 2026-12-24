"use client";

import { useState, type FormEvent } from "react";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClockIcon, SendIcon } from "@/components/fleet/modal-icons";
import { useVoiceRecorder } from "@/components/media/use-voice-recorder";
import { HOLD_REASON_MAX, HOLD_REASON_MIN } from "@/features/work/holds";
import { VOICE_MAX_SECONDS } from "@/features/work/model";
import type { Messages } from "@/i18n/types";
import { ReasonComposer } from "./reason-composer";

type Props = Readonly<{
  open: boolean;
  title: string;
  description: string;
  quarterHint: string;
  openEndedHint: string;
  reasonPlaceholder: string;
  openEnded: boolean;
  onOpenEndedChange: (openEnded: boolean) => void;
  error: string | null;
  pending: boolean;
  /** The form's "reason" field holds the reason; `voice` is the recording added to it, if any. */
  onSubmit: (event: FormEvent<HTMLFormElement>, voice: Blob | null) => void;
  onClose: () => void;
  messages: Messages;
}>;

/**
 * The hold form (15 minutes or open-ended, with a reason and an optional recording): a Worker's own task (room for a
 * higher-priority one) and, since 2026-12-22, an assigned task. The texts tell the two apart;
 * the rules are the database's.
 */
export function HoldDialog(props: Props) {
  const { open, title, description, pending, onClose } = props;
  return (
    <FleetModal open={open} onClose={() => { if (!pending) onClose(); }} titleId="hold-task-title" title={title} description={description} busy={pending} icon={<ClockIcon />}>
      {/* Mounted only while open: closing releases the microphone and drops the recording. */}
      {open ? <HoldForm {...props} /> : null}
    </FleetModal>
  );
}

function HoldForm({ quarterHint, openEndedHint, reasonPlaceholder, openEnded, onOpenEndedChange, error, pending, onSubmit, onClose, messages }: Props) {
  const holds = messages.operations.hold;
  const [voice, setVoice] = useState<Blob | null>(null);
  const recorder = useVoiceRecorder({ maxSeconds: VOICE_MAX_SECONDS, onChange: setVoice });
  const recording = recorder.state === "recording";
  return (
    <form className="fleet-form" onSubmit={(event) => { if (recording) event.preventDefault(); else onSubmit(event, voice); }} aria-busy={pending || undefined}>
      <fieldset className="fleet-fieldset" disabled={pending}>
        <div className="field" role="radiogroup" aria-labelledby="hold-duration-label">
          <span className="field-label" id="hold-duration-label">{holds.duration} <span className="required">*</span></span>
          <div className="hold-choices">
            {[{ open: false, label: holds.quarter, hint: quarterHint }, { open: true, label: holds.openEnded, hint: openEndedHint }].map((choice) => (
              <label key={choice.label} className="branch-evaluation-toggle">
                <input type="radio" name="duration" checked={openEnded === choice.open} onChange={() => onOpenEndedChange(choice.open)} />
                <span><strong>{choice.label}</strong><small>{choice.hint}</small></span>
              </label>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="field-label" id="hold-reason-label">{holds.reason} <span className="required">*</span></span>
          <ReasonComposer messages={messages} labelId="hold-reason-label" name="reason" minLength={HOLD_REASON_MIN} maxLength={HOLD_REASON_MAX} placeholder={reasonPlaceholder}
            recorder={recorder} disabled={pending} invalid={error !== null} />
        </div>
        {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        <ModalActions>
          <button className="btn primary" type="submit" disabled={recording} aria-busy={pending || undefined}><SendIcon />{pending ? holds.submitting : holds.submit}</button>
          <button className="btn secondary" type="button" onClick={onClose}><CancelIcon />{holds.cancel}</button>
        </ModalActions>
      </fieldset>
    </form>
  );
}
