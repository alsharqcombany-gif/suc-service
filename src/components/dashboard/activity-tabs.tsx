"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

type ActivityTab = Readonly<{
  key: string;
  label: string;
  /** Shown on the tab, already formatted, e.g. how many requests await a decision; omit when there are none. */
  count?: string;
  content: ReactNode;
  /** Header controls for this tab only, e.g. "Show all". */
  actions?: ReactNode;
}>;

/**
 * The "Latest activity" card with its tabs (user request 2026-12-15): Activities and Extension requests,
 * the tabs at the end of the card header. Used by the Admin and Follow-up dashboards.
 */
export function ActivityTabsPanel({ id, title, description, label, tabs, sizeKey = "" }: Readonly<{
  id?: string;
  /** The card's filter (e.g. branch and period): a new one measures the card's height anew. */
  sizeKey?: string;
  title: string;
  description: ReactNode;
  label: string;
  tabs: readonly ActivityTab[];
}>) {
  const [active, setActive] = useState(tabs[0]?.key);
  const current = tabs.find((tab) => tab.key === active) ?? tabs[0];
  const panelId = (key: string) => `${id ?? "activity"}-${key}`;
  const card = useRef<HTMLElement>(null);
  // The height kept: it only grows (a tab fitted or grown later never shrinks the card) until the window
  // size or the card's filter changes, which measure it anew.
  const floor = useRef({ key: sizeKey, height: 0 });
  const [, setViewport] = useState(0);
  useEffect(() => {
    const onResize = () => { floor.current = { ...floor.current, height: 0 }; setViewport((value) => value + 1); };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // One height for every tab (user request 2026-12-17): the card keeps the height of its tallest tab (within
  // its cap), so switching tabs never resizes it. Measured before paint by showing each tab in turn; the
  // tabs are restored as they were, so nothing flashes.
  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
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
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const height = Math.ceil(element.getBoundingClientRect().height);
      if (height > floor.current.height) { floor.current.height = height; element.style.minHeight = `${height}px`; }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <article ref={card} className="panel admin-dashboard-activity-panel dashboard-capped" id={id}>
      <header className="panel-head activity-tabs-head">
        <div className="panel-title">
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
        <div className="activity-tabs-tools">
          {current?.actions}
          <div className="segmented activity-tabs" role="tablist" aria-label={label}>
            {tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                id={`${panelId(tab.key)}-tab`}
                aria-selected={tab.key === current?.key}
                aria-controls={panelId(tab.key)}
                onClick={() => setActive(tab.key)}
              >
                {tab.label}
                {tab.count ? <b className="activity-tab-count">{tab.count}</b> : null}
              </button>
            ))}
          </div>
        </div>
      </header>
      {/* Every tab stays mounted, only hidden (2026-12-17): going back to a tab shows the rows already loaded, without reading them again. */}
      {tabs.map((tab) => (
        <div key={tab.key} role="tabpanel" id={panelId(tab.key)} aria-labelledby={`${panelId(tab.key)}-tab`} hidden={tab.key !== current?.key}>
          {tab.content}
        </div>
      ))}
    </article>
  );
}
