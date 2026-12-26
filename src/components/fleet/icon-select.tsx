"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { ChevronIcon } from "@/components/worker/task-icons";
import { foldSearchText } from "@/lib/search-text";
import { listPlacement } from "./multi-select";

export type IconSelectChoice = Readonly<{ id: string; label: string; icon?: ReactNode }>;

/**
 * Single choice with an icon beside each entry (user request 2026-12-21): a
 * native `<select>` cannot show images. Behaves like one: a button (give its
 * `id` to a `<label htmlFor>`) opens a listbox; arrows, Home/End, typing a
 * name, Enter/Space, Escape and Tab work. `name` sends the value with the form;
 * `search` adds a filter field above the entries (long lists).
 * "required" is checked by the form, not the browser. Do not wrap it in a `<label>`.
 */
export function IconSelect({ id, name, value, choices, placeholder, search, onChange, invalid, required, disabled }: Readonly<{
  id: string;
  name?: string;
  value: string;
  choices: readonly IconSelectChoice[];
  /** Shown while nothing is chosen. */
  placeholder: string;
  search?: Readonly<{ label: string; noMatches: string }>;
  onChange: (value: string) => void;
  invalid?: boolean;
  required?: boolean;
  disabled?: boolean;
}>) {
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState("");
  const searchField = useRef<HTMLInputElement>(null);
  const [placement, setPlacement] = useState<CSSProperties | null>(null);
  const chosen = choices.find((choice) => choice.id === value);
  const needle = open && search ? foldSearchText(query) : "";
  const shown = needle ? choices.filter((choice) => foldSearchText(choice.label).includes(needle)) : choices;
  const optionId = (index: number) => `${listId}-${index}`;

  // Follows the button while open, as MultiSelect does.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => { if (button.current) setPlacement(listPlacement(button.current.getBoundingClientRect())); };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => { window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  useEffect(() => {
    if (open) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  // Once the list has its place: until then it is hidden and cannot take the focus. Not on touch screens, where it
  // would raise the keyboard over the list before the person asks to search.
  const placed = placement !== null;
  useEffect(() => {
    if (open && placed && window.matchMedia("(hover: hover) and (pointer: fine)").matches) searchField.current?.focus({ preventScroll: true });
  }, [open, placed]);

  function show() {
    setQuery("");
    setActive(Math.max(0, choices.findIndex((choice) => choice.id === value)));
    setOpen(true);
  }

  function filter(text: string) {
    setQuery(text);
    setActive(0);
  }

  function pick(index: number) {
    const choice = shown[index];
    if (!choice) return;
    onChange(choice.id);
    setOpen(false);
    button.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const last = Math.max(0, shown.length - 1);
    const { key } = event;
    const searching = event.target === searchField.current;
    if (!choices.length) return;
    if (open && key === "Escape") {
      // Closes the list only, not the dialog around it.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      return button.current?.focus();
    }
    if (key === "Tab") return setOpen(false);
    if (key === "Enter" || (key === " " && !searching)) {
      event.preventDefault();
      return open ? pick(active) : show();
    }
    if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      return open ? setActive(Math.min(last, Math.max(0, active + (key === "ArrowDown" ? 1 : -1)))) : show();
    }
    if (open && !searching && (key === "Home" || key === "End")) {
      event.preventDefault();
      return setActive(key === "Home" ? 0 : last);
    }
    if (key.length === 1 && !searching && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (search) {
        // The letter starts the search.
        event.preventDefault();
        if (!open) show();
        filter((open ? query : "") + key);
        return searchField.current?.focus({ preventScroll: true });
      }
      const text = (event.timeStamp - typed.current.at < 700 ? typed.current.text : "") + key.toLocaleLowerCase();
      typed.current = { text, at: event.timeStamp };
      const match = choices.findIndex((choice) => choice.label.toLocaleLowerCase().startsWith(text));
      if (match < 0) return;
      setOpen(true);
      setActive(match);
    }
  }

  const options = open ? shown.map((choice, index) => (
    <li
      key={choice.id}
      id={optionId(index)}
      role="option"
      aria-selected={choice.id === value}
      className={`task-combo-option${index === active ? " is-active" : ""}`}
      onPointerMove={() => { if (index !== active) setActive(index); }}
      onClick={() => pick(index)}
    >
      <span className="icon-select-icon" aria-hidden="true">{choice.icon}</span>
      <span>{choice.label}</span>
    </li>
  )) : null;

  return (
    <div className="icon-select" ref={root}>
      {name ? <input type="hidden" name={name} value={value} /> : null}
      <button
        ref={button}
        id={id}
        type="button"
        className={`select icon-select-button${chosen ? "" : " is-placeholder"}`}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? optionId(active) : undefined}
        aria-required={required || undefined}
        aria-invalid={invalid || undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
      >
        {chosen?.icon ? <span className="icon-select-icon" aria-hidden="true">{chosen.icon}</span> : null}
        <span className="icon-select-label">{chosen?.label ?? placeholder}</span>
        <ChevronIcon size={18} />
      </button>
      {open && search ? (
        <div className="task-combo-list icon-select-list" style={placement ?? { visibility: "hidden" }}>
          <input
            ref={searchField}
            className="input task-combo-search"
            type="search"
            value={query}
            onChange={(event) => filter(event.currentTarget.value)}
            onKeyDown={onKeyDown}
            placeholder={search.label}
            role="combobox"
            aria-label={search.label}
            aria-autocomplete="list"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={shown.length ? optionId(active) : undefined}
            autoComplete="off"
            enterKeyHint="done"
          />
          {shown.length ? null : <p className="task-combo-empty" role="status">{search.noMatches}</p>}
          <ul className="icon-select-options" id={listId} ref={list} role="listbox" aria-labelledby={id}>{options}</ul>
        </div>
      ) : open ? (
        <ul className="task-combo-list icon-select-list" id={listId} ref={list} role="listbox" aria-labelledby={id} style={placement ?? { visibility: "hidden" }}>{options}</ul>
      ) : null}
    </div>
  );
}
