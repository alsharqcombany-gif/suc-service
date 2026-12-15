"use client";

import { useState, type ReactNode } from "react";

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
export function ActivityTabsPanel({ id, title, description, label, tabs }: Readonly<{
  id?: string;
  title: string;
  description: ReactNode;
  label: string;
  tabs: readonly ActivityTab[];
}>) {
  const [active, setActive] = useState(tabs[0]?.key);
  const current = tabs.find((tab) => tab.key === active) ?? tabs[0];
  const panelId = (key: string) => `${id ?? "activity"}-${key}`;

  return (
    <article className="panel admin-dashboard-activity-panel dashboard-capped" id={id}>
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
      {current ? (
        <div role="tabpanel" id={panelId(current.key)} aria-labelledby={`${panelId(current.key)}-tab`}>
          {current.content}
        </div>
      ) : null}
    </article>
  );
}
