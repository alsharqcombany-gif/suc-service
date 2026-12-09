"use client";

import { useEffect, useRef, type ReactNode } from "react";

type Props = Readonly<{
  open: boolean;
  onClose: () => void;
  titleId: string;
  title: string;
  description?: string;
  closeLabel: string;
  wide?: boolean;
  busy?: boolean;
  /** Optional round icon beside the title (header layout). */
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
}>;

/**
 * Native `<dialog class="modal-card">` (design-system modals.md): focus moves
 * in on open and back to the trigger on close; Escape and the backdrop close
 * it unless a save is in progress.
 */
export function FleetModal({ open, onClose, titleId, title, description, closeLabel, wide, busy, icon, className, children }: Props) {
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
      <button className="icon-btn subtle modal-close" type="button" aria-label={closeLabel} onClick={requestClose} disabled={busy}>×</button>
      {icon ? (
        <header className="modal-head">
          <span className="modal-head-icon" aria-hidden="true">{icon}</span>
          <div>
            <h2 id={titleId}>{title}</h2>
            {description ? <p>{description}</p> : null}
          </div>
        </header>
      ) : (
        <>
          <h2 id={titleId}>{title}</h2>
          {description ? <p>{description}</p> : null}
        </>
      )}
      {open ? children : null}
    </dialog>
  );
}
