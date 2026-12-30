"use client";

import { useEffect, useRef } from "react";

const NOT_TYPED = new Set(["hidden", "file", "checkbox", "radio", "button", "submit", "reset", "range", "color"]);

/**
 * Put last inside a form that is on the page when it opens and keeps its text in state. On a slow phone a person can
 * type before the page's code has started; React never hears of it, and the next change on the page emptied the field
 * (found 2026-12-29). As soon as the form has started, such text is said again, like freshly typed.
 */
export function EarlyTyping() {
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const holder = marker.current?.closest<HTMLElement>("form, [data-fills]");
    for (const field of holder?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea") ?? []) {
      const text = field.value;
      // `defaultValue`: what the server put there. Lists are left alone: choosing again could ask or save something.
      if (NOT_TYPED.has(field.type) || field.readOnly || field.disabled || text === "" || text === field.defaultValue) continue;
      const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const set = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      // React took the text for the field's first value, so the same text again would not count as a change.
      for (const value of ["", text]) {
        set?.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
  }, []);
  return <span ref={marker} hidden />;
}
