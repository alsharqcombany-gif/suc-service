"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { DialogIcon } from "@/components/fleet/modal-icons";

type Props = Readonly<{
  open: boolean;
  onClose: () => void;
  titleId: string;
  title: string;
  description?: string;
  /** Wider card (forms with two columns). */
  wide?: boolean;
  busy?: boolean;
  /** Icon in the header tile; a generic dialog icon when omitted. */
  icon?: ReactNode;
  /** Header tile colour: brand (default), danger (delete, reject), or success. */
  tone?: "brand" | "danger" | "success";
  className?: string;
  children: ReactNode;
}>;

/**
 * The one dialog card of the app (user decision 2026-12-12, modelled on the
 * "إسناد مهمة" dialog): a native `<dialog class="modal-card">` with a tinted
 * header (icon tile, title, description), a padded body, and the actions in a
 * `ModalActions` footer: the main action first, then Cancel. There is no
 * corner × button; Cancel, Escape and the backdrop close it unless a save is
 * in progress. Focus moves in on open and back to the trigger on close.
 */
export function FleetModal({ open, onClose, titleId, title, description, wide, busy, icon, tone = "brand", className, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const trigger = useRef<Element | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      trigger.current = document.activeElement;
      dialog.showModal();
    }
    if (!open && dialog.open) {
      dialog.close();
      if (trigger.current instanceof HTMLElement) trigger.current.focus();
    }
  }, [open]);

  function requestClose() {
    if (!busy) onClose();
  }

  return (
    <dialog
      ref={ref}
      className={`modal-card fleet-modal${wide ? " fleet-modal-wide" : ""}${className ? ` ${className}` : ""}`}
      aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); requestClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) requestClose(); }}
    >
      <ModalHeader titleId={titleId} title={title} description={description} icon={icon} tone={tone} />
      <div className="modal-body">{open ? children : null}</div>
    </dialog>
  );
}

/** The standard dialog header; also used by the few native dialogs that keep their own open/close logic. */
export function ModalHeader({ titleId, title, description, descriptionId, icon, tone = "brand" }: Readonly<{
  titleId?: string;
  title: string;
  description?: ReactNode;
  descriptionId?: string;
  icon?: ReactNode;
  tone?: "brand" | "danger" | "success";
}>) {
  return (
    <header className="modal-head">
      <span className={`modal-head-icon${tone !== "brand" ? ` tone-${tone}` : ""}`} aria-hidden="true">{icon ?? <DialogIcon />}</span>
      <div>
        <h2 id={titleId}>{title}</h2>
        {description ? <p id={descriptionId}>{description}</p> : null}
      </div>
    </header>
  );
}

/**
 * The dialog footer: centred, separated by a line, large buttons. Put the
 * main action first and Cancel (`btn secondary` with `CancelIcon`) last.
 */
export function ModalActions({ children, className }: Readonly<{ children: ReactNode; className?: string }>) {
  return <footer className={`modal-footer${className ? ` ${className}` : ""}`}>{children}</footer>;
}
