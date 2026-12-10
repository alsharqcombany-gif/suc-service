/**
 * Report download: a print-ready HTML page, one branch per page, saved as PDF
 * from the browser's print dialog (which renders Arabic text correctly).
 */

export type ExportCell = string | number | null;

export type ExportTable = Readonly<{
  /** Header groups over the columns, in order; spans add up to the column count. */
  groups: readonly Readonly<{ label: string; span: number }>[];
  columns: readonly string[];
  rows: readonly (readonly ExportCell[])[];
  footer?: readonly ExportCell[];
  /** Indexes of money columns (formatted as currency when printed). */
  moneyColumns?: readonly number[];
}>;

export type ExportIcon = "branch" | "person" | "calendar";

/** One page of the download (a branch): a few labelled facts and its table. */
export type ExportSection = Readonly<{
  facts: readonly Readonly<{ label: string; value: string; icon?: ExportIcon }>[];
  table: ExportTable;
}>;

export type ExportDocument = Readonly<{
  title: string;
  /** "Report generated: …", printed at the top of each page. */
  generated: string;
  /** File name without extension. */
  fileBase: string;
  /** Printed one per page. */
  sections: readonly ExportSection[];
  /** Text for an empty cell. */
  empty: string;
}>;

const html = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Tables with at least this many rows stretch to fill the rest of the page (a month of days does). */
const FILL_FROM_ROWS = 20;

const PRINT_ICONS: Record<ExportIcon | "clock", string> = {
  branch: '<path d="M4 21V5l7-2v18M11 9h9v12M4 21h17M7 8h1M7 12h1M7 16h1M14 13h2M14 17h2"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 17h.01M12 17h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
};

/** A standalone, print-ready HTML page (landscape A4); each section starts on a new page. */
export function buildPrintHtml(doc: ExportDocument, locale: string, dir: "rtl" | "ltr"): string {
  const number = new Intl.NumberFormat(locale);
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: "SAR", maximumFractionDigits: 0 });
  const tableHtml = (table: ExportTable) => {
    const moneyColumns = new Set(table.moneyColumns ?? []);
    const show = (cell: ExportCell, index: number) => {
      if (cell === null) return `<span class="na">${html(doc.empty)}</span>`;
      if (typeof cell === "number") return html(moneyColumns.has(index) ? money.format(cell) : number.format(cell));
      return html(cell);
    };
    const cells = (row: readonly ExportCell[]) => row.map((cell, index) => `<td>${show(cell, index)}</td>`).join("");
    const groups = table.groups.length ? `<tr class="groups">${table.groups.map((group) => `<th colspan="${group.span}">${html(group.label)}</th>`).join("")}</tr>` : "";
    return `<table><thead>${groups}<tr>${table.columns.map((label) => `<th>${html(label)}</th>`).join("")}</tr></thead>`
      + `<tbody>${table.rows.map((row) => `<tr>${cells(row)}</tr>`).join("")}</tbody>`
      + (table.footer ? `<tfoot><tr>${cells(table.footer)}</tr></tfoot>` : "")
      + "</table>";
  };
  const icon = (name: ExportIcon | "clock") => `<svg viewBox="0 0 24 24" aria-hidden="true">${PRINT_ICONS[name]}</svg>`;
  // Branch, supervisor and month side by side under the title.
  const facts = (items: ExportSection["facts"]) => items.map((fact) => `<div><span class="tile">${icon(fact.icon ?? "branch")}</span><span><dt>${html(fact.label)}</dt><dd>${html(fact.value)}</dd></span></div>`).join("");
  const sections = doc.sections.map((section) => `<section class="page">
<div class="info">
<div class="info-head"><h1>${icon("calendar")}${html(doc.title)}</h1><p class="generated">${icon("clock")}${html(doc.generated)}</p></div>
<dl class="info-body">${facts(section.facts)}</dl>
</div>
<div class="table-wrap${section.table.rows.length >= FILL_FROM_ROWS ? " fill" : ""}">${tableHtml(section.table)}</div>
</section>`).join("");
  return `<!DOCTYPE html><html lang="${html(locale)}" dir="${dir}"><head><meta charset="utf-8"><title>${html(doc.fileBase)}</title>
<style>
/* No page margin: the browser then prints no header/footer (title, address, date, page count). */
@page { size: A4 landscape; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; }
body { color: #1d2939; font: 10px/1.25 "Segoe UI", Tahoma, "Noto Sans Arabic", Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
/* One branch per A4 landscape page (297 × 210 mm). */
.page { display: flex; flex-direction: column; height: 209mm; padding: 8mm 10mm; overflow: hidden; break-after: page; }
.page:last-child { break-after: auto; }
.info { flex: none; margin-bottom: 14px; }
.info-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-bottom: 5px; border-bottom: 1.5px solid #1d3f91; }
.info h1 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 15px; }
.info svg { width: 16px; height: 16px; flex: none; fill: none; stroke: #4f6bed; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.info-body { display: flex; justify-content: flex-start; align-items: center; gap: 70px; padding: 9px 4px 0; }
dl { margin: 0; }
dl > div { display: flex; align-items: center; gap: 9px; }
.tile { display: grid; place-items: center; width: 26px; height: 26px; border-radius: 7px; background: #eef2ff; }
dt { color: #667085; font-size: 9.5px; }
dd { margin: 0; color: #101828; font-size: 13px; font-weight: 700; line-height: 1.2; }
.generated { display: flex; align-items: center; gap: 6px; margin: 0; color: #475467; font-size: 10px; }
.generated svg { width: 13px; height: 13px; stroke: #667085; }
.table-wrap { flex: 1; min-height: 0; }
table { width: 100%; border-collapse: collapse; }
.table-wrap.fill table { height: 100%; }
th, td { padding: 2px 5px; border: 1px solid #d0d5dd; text-align: center; }
td { white-space: nowrap; }
th { background: #eef2ff; font-weight: 700; line-height: 1.15; }
tr.groups th { background: #dfe6fb; }
tbody tr:nth-child(even) td { background: #f8f9fc; }
tfoot td { background: #eef2ff; font-weight: 700; }
.na { color: #98a2b3; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
</style></head><body>${sections}</body></html>`;
}
