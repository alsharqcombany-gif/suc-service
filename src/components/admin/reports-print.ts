import { buildPrintHtml, type ExportDocument } from "@/features/reports/export";
import type { Direction } from "@/i18n/config";

/** Prints a report from a hidden frame; the browser's print dialog saves it as PDF. */
export function printReport(document_: ExportDocument, locale: string, dir: Direction) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;inset-inline-end:0;bottom:0;width:0;height:0;border:0;";
  frame.srcdoc = buildPrintHtml(document_, locale, dir);
  frame.onload = () => {
    const view = frame.contentWindow;
    if (!view) return frame.remove();
    view.addEventListener("afterprint", () => window.setTimeout(() => frame.remove(), 0));
    view.focus();
    view.print();
  };
  document.body.append(frame);
}
