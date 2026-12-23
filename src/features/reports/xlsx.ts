import type { ExportCell, ExportDocument, ExportSection } from "./export";

/**
 * Report download as an Excel workbook: one sheet per section (branch), with
 * the same facts, table and totals as the printed page. Numbers and dates stay
 * real values, so they can be summed and sorted. An .xlsx file is a zip of XML
 * parts; the few parts needed are written here, uncompressed, without a library.
 */

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Indexes into `cellXfs` in STYLES. */
const STYLE = { plain: 0, title: 1, bold: 2, group: 3, header: 4, text: 5, integer: 6, decimal: 7, money: 8, date: 9, empty: 10, totalText: 11, totalInteger: 12, totalDecimal: 13, totalMoney: 14 } as const;

const xf = (numFmt: number, font: number, fill: number, border: number, align = "") =>
  `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"${align ? ` applyAlignment="1"><alignment ${align}/></xf>` : "/>"}`;
const CENTER = 'horizontal="center" vertical="center"';
const side = (name: string) => `<${name} style="thin"><color rgb="FFD0D5DD"/></${name}>`;
const solid = (color: string) => `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/></patternFill></fill>`;

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";

const STYLES = `${XML}<styleSheet xmlns="${MAIN}">
<numFmts count="3"><numFmt numFmtId="164" formatCode="#,##0.0#"/><numFmt numFmtId="165" formatCode="#,##0.00&quot; SAR&quot;"/><numFmt numFmtId="166" formatCode="yyyy\\-mm\\-dd"/></numFmts>
<fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="15"/><color rgb="FF1D3F91"/><name val="Calibri"/></font><font><sz val="11"/><color rgb="FF98A2B3"/><name val="Calibri"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${solid("FFEEF2FF")}${solid("FFDFE6FB")}</fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${["left", "right", "top", "bottom"].map(side).join("")}<diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="15">${[
  xf(0, 0, 0, 0), xf(0, 2, 0, 0), xf(0, 1, 0, 0),
  xf(0, 1, 3, 1, CENTER), xf(0, 1, 2, 1, `${CENTER} wrapText="1"`),
  xf(0, 0, 0, 1, CENTER), xf(3, 0, 0, 1, CENTER), xf(164, 0, 0, 1, CENTER), xf(165, 0, 0, 1, CENTER), xf(166, 0, 0, 1, CENTER), xf(0, 3, 0, 1, CENTER),
  xf(0, 1, 2, 1, CENTER), xf(3, 1, 2, 1, CENTER), xf(164, 1, 2, 1, CENTER), xf(165, 1, 2, 1, CENTER),
].join("")}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

const xml = (text: string) => text
  // Characters XML 1.0 does not allow would make Excel refuse the whole file.
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 0 → A, 25 → Z, 26 → AA. */
function columnName(index: number): string {
  let name = "";
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  return name;
}

/** Excel's day number for a YYYY-MM-DD key, or null for other text. */
function dateSerial(text: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const time = Date.parse(`${text}T00:00:00Z`);
  return Number.isNaN(time) ? null : time / 86_400_000 + 25_569;
}

/** Valid, unique sheet names: at most 31 characters, none of []:*?/\, no apostrophe at either end. */
function sheetNames(sections: readonly ExportSection[]): string[] {
  const used = new Set<string>();
  return sections.map((section, index) => {
    const base = (section.facts[0]?.value ?? "").replace(/[[\]:*?/\\\u0000-\u001F]/g, " ").trim().replace(/^'+|'+$/g, "").slice(0, 31).trim() || `Sheet ${index + 1}`;
    let name = base;
    for (let copy = 2; used.has(name.toLowerCase()); copy += 1) name = `${base.slice(0, 31 - ` (${copy})`.length)} (${copy})`;
    used.add(name.toLowerCase());
    return name;
  });
}

function sheetXml(doc: ExportDocument, { facts, table }: ExportSection, dir: "rtl" | "ltr"): string {
  const rows: string[] = [];
  const merges: string[] = [];
  const money = new Set(table.moneyColumns ?? []);
  const reference = (column: number) => `${columnName(column)}${rows.length + 1}`;
  // Text is always written as text, so a name starting with "=" is never run as a formula.
  const text = (column: number, value: string, style: number) => `<c r="${reference(column)}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
  const number = (column: number, value: number, style: number) => `<c r="${reference(column)}" s="${style}"><v>${value}</v></c>`;
  const push = (cells: string) => rows.push(`<row r="${rows.length + 1}">${cells}</row>`);
  const cell = (value: ExportCell, column: number, total: boolean) => {
    if (value === null || (typeof value === "number" && !Number.isFinite(value))) return text(column, doc.empty, total ? STYLE.totalText : STYLE.empty);
    if (typeof value === "number") {
      if (money.has(column)) return number(column, value, total ? STYLE.totalMoney : STYLE.money);
      if (Number.isInteger(value)) return number(column, value, total ? STYLE.totalInteger : STYLE.integer);
      return number(column, value, total ? STYLE.totalDecimal : STYLE.decimal);
    }
    const serial = total ? null : dateSerial(value);
    return serial === null ? text(column, value, total ? STYLE.totalText : STYLE.text) : number(column, serial, STYLE.date);
  };

  push(text(0, doc.title, STYLE.title));
  push(text(0, doc.generated, STYLE.plain));
  for (const fact of facts) push(text(0, fact.label, STYLE.plain) + text(1, fact.value, STYLE.bold));
  push("");
  if (table.groups.length) {
    let column = 0;
    let cells = "";
    for (const group of table.groups) {
      if (group.span > 1) merges.push(`${reference(column)}:${reference(column + group.span - 1)}`);
      for (let offset = 0; offset < group.span; offset += 1) cells += text(column + offset, offset ? "" : group.label, STYLE.group);
      column += group.span;
    }
    push(cells);
  }
  push(table.columns.map((label, column) => text(column, label, STYLE.header)).join(""));
  const headerRows = rows.length;
  for (const row of table.rows) push(row.map((value, column) => cell(value, column, false)).join(""));
  if (table.footer) push(table.footer.map((value, column) => cell(value, column, true)).join(""));

  // Wide enough for the longest text of the column, within reason; long headers wrap.
  const widths = table.columns.map((label, column) => {
    const lengths = table.rows.map((row) => String(row[column] ?? doc.empty).length + (money.has(column) ? 7 : 0));
    return Math.min(40, Math.max(14, Math.ceil(label.length / 2) + 2, ...lengths.map((length) => length + 3)));
  });
  return `${XML}<worksheet xmlns="${MAIN}"><sheetViews><sheetView${dir === "rtl" ? ' rightToLeft="1"' : ""} workbookViewId="0"><pane ySplit="${headerRows}" topLeftCell="A${headerRows + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    + (widths.length ? `<cols>${widths.map((width, column) => `<col min="${column + 1}" max="${column + 1}" width="${width}" customWidth="1"/>`).join("")}</cols>` : "")
    + `<sheetData>${rows.join("")}</sheetData>`
    + (merges.length ? `<mergeCells count="${merges.length}">${merges.map((range) => `<mergeCell ref="${range}"/>`).join("")}</mergeCells>` : "")
    + "</worksheet>";
}

/** The report as the bytes of an .xlsx file. */
export function buildWorkbook(doc: ExportDocument, dir: "rtl" | "ltr"): Uint8Array<ArrayBuffer> {
  // A workbook needs at least one sheet.
  const sections: readonly ExportSection[] = doc.sections.length ? doc.sections : [{ facts: [], table: { groups: [], columns: [], rows: [] } }];
  const names = sheetNames(sections);
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  return zip([
    ["[Content_Types].xml", `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>${names.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join("")}</Types>`],
    ["_rels/.rels", `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `${XML}<workbook xmlns="${MAIN}" xmlns:r="${RELS}"><sheets>${names.map((name, index) => `<sheet name="${xml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `${XML}<Relationships xmlns="${PACKAGE}/relationships">${names.map((_, index) => `<Relationship Id="rId${index + 1}" Type="${RELS}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}<Relationship Id="rId${names.length + 1}" Type="${RELS}/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", STYLES],
    ...sections.map((section, index): [string, string] => [`xl/worksheets/sheet${index + 1}.xml`, sheetXml(doc, section, dir)]),
  ]);
}

// ── Zip container (stored, no compression) ───────────────────────────────────

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(files: readonly (readonly [name: string, content: string])[]): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const entries = files.map(([name, content]) => {
    const data = encoder.encode(content);
    return { name: encoder.encode(name), data, crc: crc32(data) };
  });
  const directorySize = entries.reduce((sum, entry) => sum + 46 + entry.name.length, 0);
  const size = entries.reduce((sum, entry) => sum + 30 + entry.name.length + entry.data.length, 0) + directorySize + 22;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;
  const u16 = (value: number) => { view.setUint16(at, value, true); at += 2; };
  const u32 = (value: number) => { view.setUint32(at, value, true); at += 4; };
  const bytes = (value: Uint8Array) => { out.set(value, at); at += value.length; };
  /** The fields a local header and a directory entry share. Dated 1980-01-01, the format's first day. */
  const common = (entry: (typeof entries)[number]) => {
    u16(20); u16(0x0800); u16(0); u16(0); u16(0x0021);
    u32(entry.crc); u32(entry.data.length); u32(entry.data.length); u16(entry.name.length); u16(0);
  };
  const offsets = entries.map((entry) => {
    const offset = at;
    u32(0x04034b50); common(entry); bytes(entry.name); bytes(entry.data);
    return offset;
  });
  const directoryAt = at;
  entries.forEach((entry, index) => {
    u32(0x02014b50); u16(20); common(entry); u16(0); u16(0); u16(0); u32(0); u32(offsets[index]); bytes(entry.name);
  });
  u32(0x06054b50); u16(0); u16(0); u16(entries.length); u16(entries.length); u32(directorySize); u32(directoryAt); u16(0);
  return out;
}
