"use client";

import { useEffect, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { downloadCurrentReport } from "@/features/reports/actions";
import type { EmployeeRole, ReportTab } from "@/features/reports/model";
import type { Direction } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { saveReportWorkbook } from "./reports-excel";
import { printReport } from "./reports-print";

type Props = Readonly<{
  copy: Messages["reportsPage"]["monthly"];
  locale: string;
  dir: Direction;
  /** The report on screen now: the server builds it from these and records it in the history. */
  request: Readonly<{ tab: ReportTab; month: string; branch: string | null; role: EmployeeRole | null }>;
}>;

/**
 * "Download current report": a menu with PDF (the print dialog) and Excel (an
 * .xlsx file). Either way the report is saved to the history.
 */
export function ReportsDownloadMenu({ copy, locale, dir, request }: Props) {
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  // The menu closes on a press outside it or Escape, which returns to the button.
  useEffect(() => {
    if (!open) return;
    const onPress = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onPress);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onPress); document.removeEventListener("keydown", onKey); };
  }, [open]);

  /** Two entries: either arrow moves to the other one. Tab leaves and closes. */
  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") { setOpen(false); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    [...event.currentTarget.querySelectorAll("button")].find((item) => item !== document.activeElement)?.focus();
  };

  const download = (format: "pdf" | "excel") => {
    setOpen(false);
    setNotice(null);
    button.current?.focus();
    startTransition(async () => {
      const result = await downloadCurrentReport({ locale, ...request }).catch(() => ({ ok: false as const }));
      if (!result.ok) {
        setNotice(copy.exportFailed);
        return;
      }
      if (!result.saved) setNotice(copy.exportNotSaved);
      if (format === "excel") saveReportWorkbook(result.document, dir);
      else printReport(result.document, locale, dir);
    });
  };

  return (
    <span className="reports-download" ref={root}>
      <button ref={button} type="button" className="btn primary reports-download-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)} disabled={pending} aria-busy={pending || undefined}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0 4-4m-4 4-4-4M5 19h14" /></svg>
        {pending ? copy.exportPreparing : copy.exportButton}
        <svg className="reports-download-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open ? (
        <div className="communications-photo-menu reports-download-menu" role="menu" aria-label={copy.exportButton} onKeyDown={onMenuKey}>
          <button type="button" role="menuitem" autoFocus onClick={() => download("pdf")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5ZM14 3v5h5M9 13h6M9 17h4" /></svg>
            <span>{copy.exportPdf}<small>{copy.exportPdfHint}</small></span>
          </button>
          <button type="button" role="menuitem" onClick={() => download("excel")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M4 9.5h16M4 14.5h16M10 4v16" /></svg>
            <span>{copy.exportExcel}<small>{copy.exportExcelHint}</small></span>
          </button>
        </div>
      ) : null}
      {notice ? <small className="reports-download-notice" role="alert">{notice}</small> : null}
    </span>
  );
}
