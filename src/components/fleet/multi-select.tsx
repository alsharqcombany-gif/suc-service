"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type RefObject } from "react";
import { ChevronIcon, CloseIcon } from "@/components/worker/task-icons";

export type MultiSelectChoice = Readonly<{ id: string; label: string; group?: string | null }>;

/**
 * Multi-select: chosen entries as removable chips in a box, and a dropdown of
 * checkboxes overlaid below it (nothing below moves). Shared by the start-task
 * participants and the evaluation's branches / Workers (2026-12-19).
 *
 * - `hiddenName` sends each chosen id as a hidden form field.
 * - `searchLabel` adds a filter field at the top of the list (long lists).
 * - Choices with a `group` are listed under that group's heading.
 * - `open` / `onOpenChange` let a caller's label open the list too; clicks
 *   inside `containerRef` (default: this component) do not close it.
 * - The list is placed against the viewport (fixed), so a scrolling dialog
 *   never cuts it off: below the box, or above it when there is more room
 *   there, its height capped to the space left (fix 2026-12-19).
 */

/** Tallest the list grows; gap kept from the box and from the viewport edge. */
const LIST_MAX = 280;
const LIST_GAP = 4;
const EDGE = 12;
/** Below this much room under the box, the list opens upward when there is more room above. */
const LIST_MIN_BELOW = 200;

/** Where an overlaid list goes; also used by `IconSelect`. */
export function listPlacement(box: DOMRect): CSSProperties {
  // With the iPhone keyboard open only part of the viewport is visible (keyboard-viewport.tsx re-places the list then).
  const visible = document.documentElement.classList.contains("suc-keyboard-open") ? window.visualViewport : null;
  const top = visible?.offsetTop ?? 0;
  const bottom = visible ? top + visible.height : window.innerHeight;
  const below = bottom - box.bottom - LIST_GAP - EDGE;
  const above = box.top - top - LIST_GAP - EDGE;
  const up = below < LIST_MIN_BELOW && above > below;
  return {
    position: "fixed",
    left: box.left,
    right: "auto",
    width: box.width,
    top: up ? "auto" : box.bottom + LIST_GAP,
    bottom: up ? window.innerHeight - box.top + LIST_GAP : "auto",
    maxHeight: Math.max(120, Math.min(LIST_MAX, up ? above : below)),
  };
}
export function MultiSelect({
  labelledBy, choices, chosen, onChange, max, placeholder, emptyText, removeLabel, hiddenName, searchLabel, noMatches, disabled, open: openProp, onOpenChange, containerRef,
}: Readonly<{
  labelledBy: string;
  choices: readonly MultiSelectChoice[] | null;
  chosen: readonly string[];
  onChange: (ids: string[]) => void;
  max?: number;
  placeholder: string;
  emptyText: string;
  removeLabel: (name: string) => string;
  hiddenName?: string;
  searchLabel?: string;
  noMatches?: string;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  containerRef?: RefObject<HTMLElement | null>;
}>) {
  const listId = useId();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpen = (value: boolean) => { setOwnOpen(value); onOpenChange?.(value); };
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<CSSProperties | null>(null);
  const names = new Map((choices ?? []).map((choice) => [choice.id, choice.label]));
  const full = max !== undefined && chosen.length >= max;

  // Follows the box while open: any scroll (the dialog's included) or resize moves the list with it.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => { if (box.current) setPlacement(listPlacement(box.current.getBoundingClientRect())); };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => { window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => { setOwnOpen(false); onOpenChange?.(false); };
    const area = () => containerRef?.current ?? root.current;
    const outside = (event: PointerEvent) => { if (!area()?.contains(event.target as Node)) close(); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } };
    const node = root.current;
    document.addEventListener("pointerdown", outside);
    node?.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); node?.removeEventListener("keydown", escape); };
  }, [open, containerRef, onOpenChange]);

  const canOpen = !disabled && choices !== null && choices.length > 0;
  /** A click anywhere on the box (not on a chip's ×) opens or closes the list; the arrow button stays the keyboard control. */
  function clickBox(event: MouseEvent<HTMLElement>) {
    if (!canOpen || (event.target as HTMLElement).closest("button")) return;
    setOpen(!open);
  }

  function toggle(id: string, on: boolean) {
    onChange(on ? (!full && !chosen.includes(id) ? [...chosen, id] : [...chosen]) : chosen.filter((value) => value !== id));
  }

  const needle = query.trim().toLocaleLowerCase();
  const shown = (choices ?? []).filter((choice) => !needle || choice.label.toLocaleLowerCase().includes(needle) || (choice.group ?? "").toLocaleLowerCase().includes(needle));
  const groups: { name: string | null; items: MultiSelectChoice[] }[] = [];
  for (const choice of shown) {
    const name = choice.group ?? null;
    const last = groups.at(-1);
    if (last && last.name === name) last.items.push(choice);
    else groups.push({ name, items: [choice] });
  }

  return (
    <div className="task-combo" ref={root}>
      {/* Mouse/touch shortcut only; keyboard users use the arrow button inside. */}
      <div className={`task-combo-box${canOpen ? " is-clickable" : ""}`} onClick={clickBox} ref={box}>
        {chosen.length === 0 ? <span className="task-combo-placeholder">{choices && choices.length > 0 ? placeholder : emptyText}</span> : null}
        {chosen.map((id) => (
          <span key={id} className="task-chip">
            {hiddenName ? <input type="hidden" name={hiddenName} value={id} /> : null}
            {names.get(id) ?? "—"}
            <button type="button" onClick={() => toggle(id, false)} disabled={disabled} aria-label={removeLabel(names.get(id) ?? "")}><CloseIcon size={14} /></button>
          </span>
        ))}
        <button
          type="button"
          className="task-combo-toggle"
          aria-haspopup="true"
          aria-expanded={open}
          aria-controls={listId}
          aria-labelledby={labelledBy}
          onClick={() => setOpen(!open)}
          disabled={!canOpen}
        >
          <ChevronIcon />
        </button>
      </div>
      {open ? (
        <div className="task-combo-list" id={listId} role="group" aria-labelledby={labelledBy} style={placement ?? { visibility: "hidden" }}>
          {searchLabel ? (
            <input className="input task-combo-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={searchLabel} aria-label={searchLabel} autoComplete="off" />
          ) : null}
          {shown.length === 0 && noMatches ? <p className="task-combo-empty">{noMatches}</p> : null}
          {groups.map((group, index) => (
            <div key={`${group.name ?? ""}-${index}`} className="task-combo-group" role={group.name ? "group" : undefined} aria-label={group.name ?? undefined}>
              {group.name ? <span className="task-combo-group-label" aria-hidden="true">{group.name}</span> : null}
              {group.items.map((choice) => {
                const selected = chosen.includes(choice.id);
                return (
                  <label key={choice.id} className="task-combo-option">
                    <input type="checkbox" checked={selected} disabled={disabled || (!selected && full)} onChange={(event) => toggle(choice.id, event.currentTarget.checked)} />
                    <span>{choice.label}</span>
                  </label>
                );
              })}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
