"use client";

import type { FormEvent } from "react";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClockIcon, SendIcon } from "@/components/fleet/modal-icons";
import { HOLD_REASON_MAX, HOLD_REASON_MIN } from "@/features/work/holds";
import type { Messages } from "@/i18n/types";

/**
 * The hold form (15 minutes or open-ended, with a reason): a Worker's own task (room for a
 * higher-priority one) and, since 2026-12-22, an assigned task. The texts tell the two apart;
 * the rules are the database's.
 */
export function HoldDialog({ open, title, description, quarterHint, openEndedHint, reasonPlaceholder, openEnded, onOpenEndedChange, error, pending, onSubmit, onClose, messages }: Readonly<{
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
  /** The form's "reason" field holds the reason. */
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onClose: () => void;
  messages: Messages;
}>) {
  const holds = messages.operations.hold;
  return (
    <FleetModal open={open} onClose={() => { if (!pending) onClose(); }} titleId="hold-task-title" title={title} description={description} busy={pending} icon={<ClockIcon />}>
      {open ? (
        <form className="fleet-form" onSubmit={onSubmit} aria-busy={pending || undefined}>
          <fieldset className="fleet-fieldset" disabled={pending}>
            <div className="field" role="radiogroup" aria-labelledby="hold-duration-label">
              <span className="field-label" id="hold-duration-label">{holds.duration} <span className="required">*</span></span>
              {[{ open: false, label: holds.quarter, hint: quarterHint }, { open: true, label: holds.openEnded, hint: openEndedHint }].map((choice) => (
                <label key={choice.label} className="branch-evaluation-toggle">
                  <input type="radio" name="duration" checked={openEnded === choice.open} onChange={() => onOpenEndedChange(choice.open)} />
                  <span><strong>{choice.label}</strong><small>{choice.hint}</small></span>
                </label>
              ))}
            </div>
            <label className="field">
              <span className="field-label">{holds.reason} <span className="required">*</span></span>
              <textarea className="textarea" name="reason" rows={3} required minLength={HOLD_REASON_MIN} maxLength={HOLD_REASON_MAX} placeholder={reasonPlaceholder} dir="auto" aria-invalid={error ? true : undefined} />
            </label>
            {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
            <ModalActions>
              <button className="btn primary" type="submit" aria-busy={pending || undefined}><SendIcon />{pending ? holds.submitting : holds.submit}</button>
              <button className="btn secondary" type="button" onClick={onClose}><CancelIcon />{holds.cancel}</button>
            </ModalActions>
          </fieldset>
        </form>
      ) : null}
    </FleetModal>
  );
}
