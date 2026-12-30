"use client";

import { useState, type FormEvent } from "react";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClockIcon, SendIcon } from "@/components/fleet/modal-icons";
import { HOLD_REASON_MAX } from "@/features/work/holds";
import type { Messages } from "@/i18n/types";
import { DescriptionComposer } from "./voice-recorder";

type Props = Readonly<{
  open: boolean;
  title: string;
  description: string;
  quarterHint: string;
  openEndedHint: string;
  reasonPlaceholder: string;
  /** First-use tour: the example's reason, already written. */
  exampleReason?: string;
  openEnded: boolean;
  onOpenEndedChange: (openEnded: boolean) => void;
  error: string | null;
  pending: boolean;
  /** The form's "reason" field holds the written reason; `voice` is the recording made instead of it, if any. */
  onSubmit: (event: FormEvent<HTMLFormElement>, voice: Blob | null) => void;
  onClose: () => void;
  messages: Messages;
}>;

/**
 * The hold form (15 minutes or open-ended, with a reason, written or recorded): a Worker's own task (room for a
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

function HoldForm({ quarterHint, openEndedHint, reasonPlaceholder, exampleReason, openEnded, onOpenEndedChange, error, pending, onSubmit, onClose, messages }: Props) {
  const holds = messages.operations.hold;
  const [voice, setVoice] = useState<Blob | null>(null);
  const [recording, setRecording] = useState(false);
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
          <DescriptionComposer messages={messages} labelId="hold-reason-label" name="reason" maxLength={HOLD_REASON_MAX} placeholder={reasonPlaceholder} initialText={exampleReason}
            disabled={pending} invalid={error !== null} onVoiceChange={setVoice} onRecordingChange={setRecording} />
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
