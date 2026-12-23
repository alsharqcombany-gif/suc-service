"use client";

import { useEffect, useId, useRef, useState } from "react";
import { GlobalSearch } from "@/components/layout/global-search";
import type { Messages } from "@/i18n/types";

/**
 * Search button of the mobile top bar (user request 2026-12-14): opens the global search field in a row under
 * the bar. It replaces the search in the page header capsule and in the drawer's profile menu on phones and
 * tablets. Closes on Escape (focus back to the button) or a tap outside.
 */
export function MobileTopbarSearch({ messages }: Readonly<{ messages: Messages }>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const label = messages.headerControls.searchButton;

  useEffect(() => {
    if (!open) return;
    rootRef.current?.querySelector<HTMLInputElement>(".mobile-topbar-search input")?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className={`mobile-topbar-icon${open ? " is-open" : ""}`}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
      </button>
      <div className="mobile-topbar-search" id={panelId} hidden={!open}>
        <GlobalSearch onNavigate={() => setOpen(false)} />
      </div>
    </div>
  );
}
