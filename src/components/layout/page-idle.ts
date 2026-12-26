"use client";

import { FormsInHand } from "@/features/live/editing";

const forms = new FormsInHand<HTMLElement>();

/** The form (or the text box standing alone) an event belongs to. Search and filter forms hold nothing to lose. */
function formOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const form = target.closest("form");
  if (!form) return target instanceof HTMLTextAreaElement ? target : null;
  return form.getAttribute("method")?.toLowerCase() === "get" || form.getAttribute("role") === "search" ? null : form;
}

if (typeof document !== "undefined") {
  const touched = (event: Event) => {
    const form = formOf(event.target);
    if (!form) return;
    if (form instanceof HTMLTextAreaElement && form.value === "") forms.cleared(form);
    else forms.touched(form, Date.now());
  };
  // Clicks too: photos, map places and vehicle plates are chosen with buttons.
  for (const type of ["input", "change", "click"]) document.addEventListener(type, touched, true);
  document.addEventListener("submit", (event) => { const form = formOf(event.target); if (form) forms.sent(form, Date.now()); }, true);
  document.addEventListener("reset", (event) => { const form = formOf(event.target); if (form) forms.cleared(form); }, true);
}

/**
 * Nothing is being filled in. An automatic refresh may restart a form that follows its record's version, and when the
 * server fails or a new version was deployed Next turns it into a full reload, which loses everything typed.
 */
export function pageIdle(): boolean {
  if (document.querySelector('dialog[open], [aria-modal="true"]')) return false;
  if (forms.any(Date.now())) return false;
  const field = document.activeElement;
  if (!(field instanceof HTMLElement)) return true;
  if (field.isContentEditable) return false;
  if (field.closest("form") && field.matches("input, textarea, select")) return false;
  return !field.matches("textarea");
}
