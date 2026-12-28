"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { cardClass, CardHead, type CardProps } from "@/components/layout/card";

export type TabItem<K extends string = string> = Readonly<{
  key: K;
  label: ReactNode;
  icon?: ReactNode;
  /** Shown on the tab, already formatted (e.g. how many await a decision); omit when there are none. */
  count?: string;
  disabled?: boolean;
  /** id of the panel this tab shows, when several tabs share one panel (e.g. filters of one list); null when the
   *  content is not one element. */
  controls?: string | null;
  /** Tooltip. */
  hint?: string;
}>;

export const tabId = (prefix: string, key: string) => `${prefix}-tab-${key}`;
export const tabPanelId = (prefix: string, key: string) => `${prefix}-panel-${key}`;

/**
 * The one tab bar of the system (user request 2026-12-19): every card and page tab uses it, so tabs look and
 * behave the same everywhere. Arrow keys (direction-aware), Home and End move between enabled tabs.
 * Dialogs keep their own `ModalTabs` strip (design system: modals).
 */
export function TabBar<K extends string>({ idPrefix, label, tabs, active, onSelect, className }: Readonly<{
  idPrefix: string;
  label: string;
  tabs: readonly TabItem<K>[];
  active: K;
  onSelect: (key: K) => void;
  className?: string;
}>) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const enabled = tabs.filter((tab) => !tab.disabled);
    const index = enabled.findIndex((tab) => tab.key === active);
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[event.key];
    let next: TabItem<K> | undefined;
    if (step !== undefined) next = enabled[(index + step + enabled.length) % enabled.length];
    else if (event.key === "Home") next = enabled[0];
    else if (event.key === "End") next = enabled[enabled.length - 1];
    if (!next) return;
    event.preventDefault();
    onSelect(next.key);
    document.getElementById(tabId(idPrefix, next.key))?.focus();
  }

  return (
    <div className={["segmented", "tab-bar", className ?? ""].filter(Boolean).join(" ")} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          id={tabId(idPrefix, tab.key)}
          aria-selected={tab.key === active}
          aria-controls={tab.controls === null ? undefined : tab.controls ?? tabPanelId(idPrefix, tab.key)}
          title={tab.hint}
          tabIndex={tab.key === active ? 0 : -1}
          disabled={tab.disabled}
          onClick={() => onSelect(tab.key)}
        >
          {tab.icon}{tab.label}
          {tab.count ? <b className="tab-count">{tab.count}</b> : null}
        </button>
      ))}
    </div>
  );
}

/** A panel of a `TabBar` placed elsewhere on the page (e.g. tabs in the page header). Stays mounted while hidden. */
export function TabPanel({ idPrefix, tab, active, className, children }: Readonly<{ idPrefix: string; tab: string; active: boolean; className?: string; children?: ReactNode }>) {
  return (
    <div className={["tab-panel", className ?? ""].filter(Boolean).join(" ")} role="tabpanel" id={tabPanelId(idPrefix, tab)} aria-labelledby={tabId(idPrefix, tab)} hidden={!active}>
      {children}
    </div>
  );
}

export type CardTab<K extends string = string> = TabItem<K> & Readonly<{
  content: ReactNode;
  /** Header controls for this tab only (e.g. "Show all"). */
  actions?: ReactNode;
  /** The URL parameter that names a record of this tab (`useFocusTarget`): a link carrying it opens the card on this tab. */
  focusParam?: string;
}>;

/**
 * A card whose content is split into tabs (the system's answer to a card with a large amount of data).
 * The tabs sit at the end of the card header. Every tab stays mounted, only hidden, so going back to a tab
 * shows what it already loaded. With the tabs in the header, the card keeps the height of its tallest tab (within its
 * kind's cap), so switching tabs never changes its shape; a management card (`layout="bar"`) fits each tab instead; a new window size or `sizeKey` measures again.
 *
 * Uncontrolled by default; pass `active` and `onSelect` to keep the tab in the URL or in the parent.
 */
export function TabbedCard<K extends string>({ id, tabs, tabsLabel, footer, layout = "head", intro, active: controlled, onSelect, sizeKey = "", as: Tag = "section", kind = "list", span, className, actions, title, description, descriptionLive, titleId, heading, compact, headClassName, lead, titleMeta, ...rest }: Omit<CardProps, "children" | "ref" | "onSelect"> & Readonly<{
  id: string;
  tabs: readonly CardTab<K>[];
  tabsLabel: string;
  active?: K;
  onSelect?: (key: K) => void;
  /** The card's filter (e.g. branch and period): a new one measures the card's height anew. */
  sizeKey?: string;
  /** Content after the tabs, shown whichever tab is selected. */
  footer?: ReactNode;
  /**
   * `head` (default): the tabs at the end of the header. `bar`: a management card holding several sections
   * (user request 2026-12-19): `intro` (e.g. summary tiles) under the header, then the tabs as a full-width bar.
   */
  layout?: "head" | "bar";
  intro?: ReactNode;
}>) {
  // A direct link to a record opens its tab, until the reader picks a tab themselves.
  const params = useSearchParams();
  const linked = tabs.find((tab) => tab.focusParam && params.get(tab.focusParam));
  const link = linked?.focusParam ? `${linked.focusParam}:${params.get(linked.focusParam)}` : null;
  const [own, setOwn] = useState<Readonly<{ key: K | undefined; link: string | null }>>({ key: tabs[0]?.key, link: null });
  const activeKey = controlled ?? (linked && own.link !== link ? linked.key : own.key);
  const current = tabs.find((tab) => tab.key === activeKey) ?? tabs[0];
  const select = (key: K) => { setOwn({ key, link }); onSelect?.(key); };
  const card = useRef<HTMLElement>(null);
  // The height kept only grows (a tab fitted or grown later never shrinks the card) until the window size or
  // the card's filter changes.
  const floor = useRef({ key: sizeKey, height: 0 });
  const [, setViewport] = useState(0);
  useEffect(() => {
    const onResize = () => { floor.current = { ...floor.current, height: 0 }; setViewport((value) => value + 1); };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Measured before paint by showing each tab in turn; the tabs are restored as they were, so nothing flashes.
  // A management card (`layout="bar"`) fits each tab instead (user request 2026-12-19: no empty space under a tab).
  // Touch layouts (≤ 1023px, as in responsive.css) let list cards grow with their content and scroll the page
  // (user report 2026-12-22), so a card held at its tallest tab only left an empty gap under a shorter one.
  const keepHeight = layout === "head";
  useLayoutEffect(() => {
    const element = card.current;
    if (!element || !keepHeight) return;
    if (isTouchLayout()) { element.style.minHeight = ""; return; }
    if (floor.current.key !== sizeKey) floor.current = { key: sizeKey, height: 0 };
    const panels = Array.from(element.querySelectorAll<HTMLElement>(":scope > [role='tabpanel']"));
    const wasHidden = panels.map((panel) => panel.hidden);
    element.style.minHeight = "";
    let tallest = 0;
    panels.forEach((_, index) => {
      panels.forEach((panel, other) => { panel.hidden = other !== index; });
      tallest = Math.max(tallest, element.getBoundingClientRect().height);
    });
    panels.forEach((panel, index) => { panel.hidden = wasHidden[index]; });
    floor.current.height = Math.max(floor.current.height, Math.ceil(tallest));
    if (floor.current.height > 0) element.style.minHeight = `${floor.current.height}px`;
  });
  // A tab that grows while shown (e.g. "Load more") raises the height kept for the others.
  useEffect(() => {
    const element = card.current;
    if (!element || !keepHeight || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (isTouchLayout()) return;
      const height = Math.ceil(element.getBoundingClientRect().height);
      if (height > floor.current.height) { floor.current.height = height; element.style.minHeight = `${height}px`; }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [keepHeight]);

  const bar = <TabBar idPrefix={id} label={tabsLabel} tabs={tabs} active={current?.key as K} onSelect={select} className={layout === "bar" ? "is-wide" : undefined} />;
  const tools = layout === "bar" ? (
    actions || current?.actions ? <div className="card-tab-tools">{current?.actions}{actions}</div> : undefined
  ) : (
    <div className="card-tab-tools">
      {current?.actions}
      {actions}
      {bar}
    </div>
  );

  return (
    <Tag {...rest} ref={card as never} id={id} className={cardClass(span, className)} data-card={kind} data-tabbed="" data-tab-layout={layout}>
      <CardHead {...{ title, description, descriptionLive, titleId, heading, compact, lead, titleMeta }} headClassName={["card-tabs-head", headClassName ?? ""].filter(Boolean).join(" ")} actions={tools} />
      {layout === "bar" ? <>{intro ? <div className="card-intro">{intro}</div> : null}<div className="card-tab-strip">{bar}</div></> : null}
      {tabs.map((tab) => (
        <div key={tab.key} className="tab-panel" role="tabpanel" id={tabPanelId(id, tab.key)} aria-labelledby={tabId(id, tab.key)} hidden={tab.key !== current?.key}>
          {tab.content}
        </div>
      ))}
      {footer}
    </Tag>
  );
}

/** True on phone and tablet layouts: must match the `max-width: 1023px` breakpoint in `responsive.css`. */
function isTouchLayout(): boolean {
  return window.matchMedia("(max-width: 1023px)").matches;
}
