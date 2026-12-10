"use client";

import { useState, useTransition } from "react";
import { downloadCurrentReport } from "@/features/reports/actions";
import type { EmployeeRole, ReportTab } from "@/features/reports/model";
import type { Direction } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { printReport } from "./reports-print";

type Props = Readonly<{
  copy: Messages["reportsPage"]["monthly"];
  locale: string;
  dir: Direction;
  /** The report on screen now: the server builds it from these and records it in the history. */
  request: Readonly<{ tab: ReportTab; month: string; branch: string | null; role: EmployeeRole | null }>;
}>;

/** "Download current report": saves the report to the history and opens the print dialog to save it as PDF. */
export function ReportsDownloadMenu({ copy, locale, dir, request }: Props) {
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);

  const download = () => {
    setNotice(null);
    startTransition(async () => {
      const result = await downloadCurrentReport({ locale, ...request });
      if (!result.ok) {
        setNotice(copy.exportFailed);
        return;
      }
      if (!result.saved) setNotice(copy.exportNotSaved);
      printReport(result.document, locale, dir);
    });
  };

  return (
    <span className="reports-download">
      <button type="button" className="btn primary reports-download-button" title={copy.exportPdfHint} onClick={download} disabled={pending} aria-busy={pending || undefined}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0 4-4m-4 4-4-4M5 19h14" /></svg>
        {pending ? copy.exportPreparing : copy.exportButton}
      </button>
      {notice ? <small className="reports-download-notice" role="alert">{notice}</small> : null}
    </span>
  );
}
