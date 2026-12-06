"use client";

import { useMemo, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import {
  DEFAULT_SORT,
  REPORT_COLUMNS,
  availableColumns,
  formatDayKey,
  sortRows,
  type ReportColumn,
  type ReportColumnId,
  type ReportFocus,
  type ReportRow,
  type ReportSort,
} from "@/features/reports/model";
import type { Messages } from "@/i18n/types";

type Copy = Messages["reportsPage"];

type Props = Readonly<{
  locale: string;
  copy: Copy;
  rows: ReportRow[];
  focus: ReportFocus;
  includeFinancial: boolean;
  toolbar: ReactNode;
}>;

const PAGE_SIZE = 50;
/** Hidden column ids, per browser. Visibility is a preference only; data access is decided on the server. */
const HIDDEN_COLUMNS_KEY = "suc.reports.hiddenColumns.v1";

const defaultHidden = () => new Set<ReportColumnId>(REPORT_COLUMNS.filter((column) => !column.defaultVisible).map((column) => column.id));

// The saved choice is an external store (localStorage): read it with
// useSyncExternalStore so the server render and hydration use the default.
const listeners = new Set<() => void>();
let memoryValue: string | null = null; // used when storage is unavailable (private mode)

function readStored(): string | null {
  try {
    return window.localStorage.getItem(HIDDEN_COLUMNS_KEY);
  } catch {
    return memoryValue;
  }
}

function writeStored(value: string | null) {
  memoryValue = value;
  try {
    if (value === null) window.localStorage.removeItem(HIDDEN_COLUMNS_KEY);
    else window.localStorage.setItem(HIDDEN_COLUMNS_KEY, value);
  } catch {
    // Storage unavailable: the choice lasts for this visit only.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => { if (event.key === HIDDEN_COLUMNS_KEY) listener(); };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function parseHidden(raw: string | null): Set<ReportColumnId> {
  if (raw === null) return defaultHidden();
  try {
    const stored: unknown = JSON.parse(raw);
    return Array.isArray(stored) ? new Set(stored.filter((value): value is ReportColumnId => typeof value === "string")) : defaultHidden();
  } catch {
    return defaultHidden();
  }
}

export function ReportsTable({ locale, copy, rows, focus, includeFinancial, toolbar }: Props) {
  const [sort, setSort] = useState<ReportSort>(DEFAULT_SORT);
  const storedHidden = useSyncExternalStore(subscribe, readStored, () => null);
  const hidden = useMemo(() => parseHidden(storedHidden), [storedHidden]);
  const [page, setPage] = useState(0);

  const number = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const money = useMemo(() => new Intl.NumberFormat(locale, { style: "currency", currency: "SAR", maximumFractionDigits: 0 }), [locale]);

  const offered = useMemo(() => availableColumns(focus, includeFinancial), [focus, includeFinancial]);
  const visible = offered.filter((column) => column.locked || !hidden.has(column.id));
  const sorted = useMemo(() => sortRows(rows, sort, locale), [rows, sort, locale]);
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);
  const pageRows = sorted.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  const toggleColumn = (id: ReportColumnId) => {
    const next = new Set(hidden);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    writeStored(JSON.stringify([...next]));
  };
  const resetColumns = () => writeStored(null);
  const changeSort = (column: ReportColumn) => {
    setSort((current) => ({
      column: column.id,
      // Dates and numbers start with the largest/newest; text starts A→Z.
      direction: current.column === column.id ? (current.direction === "asc" ? "desc" : "asc") : column.kind === "text" ? "asc" : "desc",
    }));
    setPage(0);
  };
  const format = (column: ReportColumn, row: ReportRow) => {
    const value = column.value(row);
    if (value === null) return "—";
    if (column.kind === "date") return formatDayKey(row.date, locale, { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });
    if (column.kind === "money") return money.format(Number(value));
    if (column.kind === "count") return number.format(Number(value));
    return String(value);
  };

  const groupsOffered = [...new Set(offered.map((column) => column.group))];
  const groupStart = new Set(groupsOffered.map((group) => offered.find((column) => column.group === group && visible.includes(column))?.id));
  const minWidth = 216 + visible.length * 118;

  return (
    <article className="panel span-all reports-table-panel">
      <header className="panel-head reports-table-head">
        <div className="panel-title">
          <h2>{copy.tableTitle}</h2>
          <p>{copy.tableDescription}</p>
        </div>
        <details className="reports-columns-menu">
          <summary className="btn secondary">{copy.columnsButton}</summary>
          <div className="reports-columns-popover" role="group" aria-label={copy.columnsMenuTitle}>
            <strong>{copy.columnsMenuTitle}</strong>
            {groupsOffered.map((group) => (
              <fieldset key={group}>
                <legend>{copy.groups[group]}</legend>
                {offered.filter((column) => column.group === group).map((column) => (
                  <label key={column.id} className="reports-column-option">
                    <input
                      type="checkbox"
                      checked={column.locked || !hidden.has(column.id)}
                      disabled={column.locked}
                      onChange={() => toggleColumn(column.id)}
                    />
                    <span>{copy.columns[column.id]}</span>
                    {column.locked ? <small>{copy.lockedColumn}</small> : null}
                  </label>
                ))}
              </fieldset>
            ))}
            <button type="button" className="btn secondary" onClick={resetColumns}>{copy.resetColumns}</button>
          </div>
        </details>
        {toolbar}
      </header>

      <div className="table-scroll">
        <table className="reports-table" style={{ "--table-min-width": `${minWidth}px`, "--table-min-width-mobile": `${minWidth}px` } as CSSProperties}>
          <thead>
            <tr>
              {visible.map((column) => {
                const active = sort.column === column.id;
                return (
                  <th
                    key={column.id}
                    scope="col"
                    className={[column.kind === "count" || column.kind === "money" ? "num" : "", groupStart.has(column.id) && column.group !== "primary" ? "reports-group-start" : ""].join(" ").trim() || undefined}
                    aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}
                    title={copy.definitions[column.id]}
                  >
                    <button type="button" className="reports-sort" onClick={() => changeSort(column)} aria-label={copy.sortBy.replace("{column}", copy.columns[column.id])}>
                      <span>{copy.columns[column.id]}</span>
                      <span className="reports-sort-icon" aria-hidden="true">{active ? (sort.direction === "asc" ? "▲" : "▼") : "↕"}</span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {pageRows.map((row) => (
              <tr key={row.id}>
                {visible.map((column) => (
                  <td
                    key={column.id}
                    className={[
                      column.kind === "count" || column.kind === "money" ? "num" : "",
                      column.id === "vehiclesWithOverdueCards" && row.vehiclesWithOverdueCards > 0 ? "cell-overdue" : "",
                      column.id === "outstandingSar" && (row.financial?.outstandingSar ?? 0) > 0 ? "cell-overdue" : "",
                      groupStart.has(column.id) && column.group !== "primary" ? "reports-group-start" : "",
                    ].join(" ").trim() || undefined}
                    data-label={copy.columns[column.id]}
                  >
                    {column.id === "date" ? <span className="cell-primary"><strong>{format(column, row)}</strong></span> : format(column, row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {pages > 1 ? (
        <footer className="reports-pagination">
          <div className="reports-pagination-controls">
            <button type="button" className="btn secondary" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{copy.previousPage}</button>
            <span aria-live="polite">{copy.pageStatus.replace("{page}", number.format(currentPage + 1)).replace("{pages}", number.format(pages))}</span>
            <button type="button" className="btn secondary" disabled={currentPage >= pages - 1} onClick={() => setPage(currentPage + 1)}>{copy.nextPage}</button>
          </div>
        </footer>
      ) : null}
    </article>
  );
}

