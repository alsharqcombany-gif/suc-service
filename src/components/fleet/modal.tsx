"use client";

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { DialogIcon } from "@/components/fleet/modal-icons";

type Props = Readonly<{
  open: boolean;
  onClose: () => void;
  titleId: string;
  title: string;
  description?: string;
  /** Shown at the far end of the header. */
  aside?: ReactNode;
  /** Wider card (forms with two columns). */
  wide?: boolean;
  busy?: boolean;
  /** Icon in the header tile; a generic dialog icon when omitted. */
  icon?: ReactNode;
  /** Header tile colour: brand (default), danger (delete, reject), or success. */
  tone?: "brand" | "danger" | "success";
  className?: string;
  /** Keeps what is inside while closed: a form that waits for its answer. */
  keep?: boolean;
  /** Only says something, nothing to fill in: the page is still read again under it. */
  message?: boolean;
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
export function FleetModal({ open, onClose, titleId, title, description, aside, wide, busy, icon, tone = "brand", className, keep, message, children }: Props) {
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
      data-message={message || undefined}
      onCancel={(event) => {
        // Only this dialog's own Escape or Back: React also passes on the cancel of a dialog opened over it (the camera)
        // and of a file picker inside it, which must not close the form.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        requestClose();
      }}
      onClick={(event) => { if (event.target === event.currentTarget) requestClose(); }}
    >
      <ModalHeader titleId={titleId} title={title} description={description} icon={icon} tone={tone} aside={aside} />
      <div className="modal-body">{open || keep ? children : null}</div>
    </dialog>
  );
}

/** The standard dialog header; also used by the few native dialogs that keep their own open/close logic. */
export function ModalHeader({ titleId, title, description, descriptionId, icon, aside, tone = "brand" }: Readonly<{
  titleId?: string;
  title: string;
  description?: ReactNode;
  descriptionId?: string;
  icon?: ReactNode;
  /** Shown at the far end of the header. */
  aside?: ReactNode;
  tone?: "brand" | "danger" | "success";
}>) {
  return (
    <header className="modal-head">
      <span className={`modal-head-icon${tone !== "brand" ? ` tone-${tone}` : ""}`} aria-hidden="true">{icon ?? <DialogIcon />}</span>
      <div>
        <h2 id={titleId}>{title}</h2>
        {description ? <p id={descriptionId}>{description}</p> : null}
      </div>
      {aside}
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

export type ModalTab<T extends string> = Readonly<{ id: T; label: string; icon?: ReactNode; disabled?: boolean }>;

const tabId = (prefix: string, id: string) => `${prefix}-tab-${id}`;
const panelId = (prefix: string, id: string) => `${prefix}-panel-${id}`;

/**
 * The standard tab strip for dialogs with a lot of input (modelled on the
 * "إسناد مهمة" dialog): equal-width tabs on a tinted bar, the selected tab
 * filled with the brand colour, followed directly by its `ModalTabPanel`.
 * Arrow keys (direction-aware), Home and End move between enabled tabs.
 */
export function ModalTabs<T extends string>({ idPrefix, label, tabs, active, onSelect }: Readonly<{
  idPrefix: string;
  label: string;
  tabs: readonly ModalTab<T>[];
  active: T;
  onSelect: (id: T) => void;
}>) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const enabled = tabs.filter((tab) => !tab.disabled);
    const index = enabled.findIndex((tab) => tab.id === active);
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[event.key];
    let next: ModalTab<T> | undefined;
    if (step !== undefined) next = enabled[(index + step + enabled.length) % enabled.length];
    else if (event.key === "Home") next = enabled[0];
    else if (event.key === "End") next = enabled[enabled.length - 1];
    if (!next) return;
    event.preventDefault();
    onSelect(next.id);
    document.getElementById(tabId(idPrefix, next.id))?.focus();
  }

  return (
    <div className="modal-tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          className="modal-tab"
          type="button"
          role="tab"
          id={tabId(idPrefix, tab.id)}
          aria-controls={panelId(idPrefix, tab.id)}
          aria-selected={tab.id === active}
          tabIndex={tab.id === active ? 0 : -1}
          disabled={tab.disabled}
          onClick={() => onSelect(tab.id)}
        >{tab.icon}{tab.label}</button>
      ))}
    </div>
  );
}

/** The panel of one `ModalTabs` tab. Inactive panels stay mounted but hidden, so their form fields keep their values. */
export function ModalTabPanel({ idPrefix, tab, active, children }: Readonly<{ idPrefix: string; tab: string; active: boolean; children?: ReactNode }>) {
  return (
    <section className="modal-tab-panel" role="tabpanel" id={panelId(idPrefix, tab)} aria-labelledby={tabId(idPrefix, tab)} data-tab={tab} hidden={!active} tabIndex={0}>
      {children}
    </section>
  );
}
