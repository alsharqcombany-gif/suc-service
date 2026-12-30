"use client";

import { FormsInHand } from "@/features/live/editing";

const forms = new FormsInHand<HTMLElement>();

/**
 * The form (or the text box standing alone) an event belongs to. Fields filled in outside a `<form>` are wrapped in
 * `data-fills`, on an element that goes away once they are saved. Search and filter forms hold nothing to lose.
 */
function formOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const form = target.closest<HTMLElement>("form, [data-fills]");
  if (!form) return target instanceof HTMLTextAreaElement ? target : null;
  return form.getAttribute("method")?.toLowerCase() === "get" || form.getAttribute("role") === "search" ? null : form;
}

if (typeof document !== "undefined") {
  const touched = (event: Event) => {
    const form = formOf(event.target);
    if (!form) return;
    forms.touched(form, Date.now());
  };
  // Clicks too: photos, map places and vehicle plates are chosen with buttons.
  for (const type of ["input", "change", "click"]) document.addEventListener(type, touched, true);
  document.addEventListener("submit", (event) => { const form = formOf(event.target); if (form) forms.sent(form, Date.now()); }, true);
  document.addEventListener("reset", (event) => { const form = formOf(event.target); if (form) forms.cleared(form); }, true);
}

/**
 * Shown by the page itself: an open dialog (unless it only says something), a save or upload on its way, and values that differ from what is saved
 * (`data-unsaved`, for fields that stay on the page after saving).
 */
const IN_HAND = 'dialog[open]:not([data-message]), [aria-modal="true"], form[aria-busy="true"], button[aria-busy="true"], [data-unsaved]';

/**
 * Nothing is being filled in. An automatic refresh may restart a form that follows its record's version, and when the
 * server fails or a new version was deployed Next turns it into a full reload, which loses everything typed.
 */
export function pageIdle(): boolean {
  if (document.querySelector(IN_HAND)) return false;
  if (forms.any(Date.now())) return false;
  const field = document.activeElement;
  if (!(field instanceof HTMLElement)) return true;
  if (field.isContentEditable) return false;
  if (field.closest("form, [data-fills]") && field.matches("input, textarea, select")) return false;
  return !field.matches("textarea");
}
