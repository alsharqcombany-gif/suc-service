import type { ReactNode } from "react";

export type RecordMeta = Readonly<{ key: string; icon?: ReactNode; text: ReactNode }>;

/**
 * The one tile for a managed record in a grid (user request 2026-12-19, from the "Task and evaluation management"
 * mockup): an icon tile, the title with its badges, info lines each with an icon, and the actions at the end of the
 * title row. Task types, evaluations and fault categories use it; put tiles in a `RecordGrid`.
 */
export function RecordTile({ icon, title, badges, meta, actions, footer, muted, focus }: Readonly<{
  icon?: ReactNode;
  title: ReactNode;
  badges?: ReactNode;
  meta: readonly RecordMeta[];
  /** Buttons at the end of the title row: the main one first. */
  actions?: ReactNode;
  /** Extra content under the info lines (e.g. tags). */
  footer?: ReactNode;
  /** A hidden or paused record. */
  muted?: boolean;
  /** The record a direct link can name (`useFocusTarget`), and whether it was named. */
  focus?: Readonly<{ key: string; active: boolean }>;
}>) {
  return (
    <li className={`record-tile${muted ? " is-muted" : ""}${focus?.active ? " is-focused" : ""}`} data-focus={focus?.key}>
      {icon ? <span className="icon-tile lg record-tile-icon" aria-hidden="true">{icon}</span> : null}
      <div className="record-tile-body">
        <div className="record-tile-head">
          <h3>{title}</h3>
          {badges}
        </div>
        <ul className="record-tile-meta">
          {meta.map((line) => <li key={line.key}>{line.icon ? <span aria-hidden="true">{line.icon}</span> : null}<span>{line.text}</span></li>)}
        </ul>
        {footer}
      </div>
      {actions ? <div className="record-tile-actions">{actions}</div> : null}
    </li>
  );
}

export function RecordGrid({ label, children }: Readonly<{ label?: string; children: ReactNode }>) {
  return <ul className="record-grid" aria-label={label}>{children}</ul>;
}

/** The bar at the top of a tab or section: what it holds, then its main action. */
export function SectionToolbar({ description, action }: Readonly<{ description?: ReactNode; action?: ReactNode }>) {
  return (
    <div className="section-toolbar">
      {description ? <p>{description}</p> : <span />}
      {action}
    </div>
  );
}
