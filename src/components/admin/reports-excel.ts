import type { ExportDocument } from "@/features/reports/export";
import { XLSX_MIME, buildWorkbook } from "@/features/reports/xlsx";
import type { Direction } from "@/i18n/config";

/** Saves a report as an Excel file. */
export function saveReportWorkbook(document_: ExportDocument, dir: Direction) {
  const url = URL.createObjectURL(new Blob([buildWorkbook(document_, dir)], { type: XLSX_MIME }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${document_.fileBase}.xlsx`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
