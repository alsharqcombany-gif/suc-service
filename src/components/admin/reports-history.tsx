"use client";

import { useState, useTransition } from "react";
import { downloadSavedReport } from "@/features/reports/actions";
import { formatMonthKey, type EmployeeRole } from "@/features/reports/model";
import type { ReportDownloadEntry, ReportHistoryResult } from "@/features/reports/server";
import type { Direction } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { printReport } from "./reports-print";

type Props = Readonly<{
  copy: Messages["reportsPage"];
  roleLabels: Record<EmployeeRole, string>;
  locale: string;
  dir: Direction;
  history: ReportHistoryResult;
}>;

/** "Previous reports": the reports this person downloaded, newest first; each prints again exactly as it was. */
export function ReportsHistory({ copy, roleLabels, locale, dir, history }: Props) {
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const when = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Riyadh" });

  const download = (entry: ReportDownloadEntry) => {
    setPendingId(entry.id);
    setFailedId(null);
    startTransition(async () => {
      const result = await downloadSavedReport(entry.id);
      setPendingId(null);
      if (!result.ok) {
        setFailedId(entry.id);
        return;
      }
      printReport(result.document, locale, dir);
    });
  };

  const scope = (entry: ReportDownloadEntry) => [
    copy.monthly.tabs[entry.tab],
    formatMonthKey(entry.month, locale),
    entry.branchName ?? copy.historyAllBranches,
    entry.employeeRole && entry.employeeRole in roleLabels ? roleLabels[entry.employeeRole as EmployeeRole] : null,
  ].filter(Boolean).join(" · ");

  return (
    <section className="panel span-all reports-archive" aria-labelledby="reports-archive-title">
      <header className="panel-head">
        <div className="panel-title">
          <h2 id="reports-archive-title">{copy.previousReportsTitle}</h2>
          <p>{copy.previousReportsDescription}</p>
        </div>
      </header>
      {!history.ok ? (
        <p className="empty-state centered">{history.reason === "notConfigured" ? copy.historyNotConfigured : copy.historyUnavailable}</p>
      ) : history.entries.length === 0 ? (
        <p className="empty-state centered">{copy.historyEmpty}</p>
      ) : (
        <div className="reports-archive-list">
          {history.entries.map((entry) => (
            <article className="reports-archive-row" key={entry.id}>
              <div className="reports-archive-copy">
                <strong>{entry.title}</strong>
                <small>{scope(entry)}</small>
                <small>{copy.historyDownloadedAt.replace("{time}", when.format(entry.createdAt))}</small>
              </div>
              {entry.includesFinancial ? <span className="status sm tone-warning">{copy.historyFinancial}</span> : null}
              {failedId === entry.id ? <small className="reports-download-notice" role="alert">{copy.historyFailed}</small> : null}
              <button className="btn secondary" type="button" onClick={() => download(entry)} disabled={pendingId !== null} aria-busy={pendingId === entry.id || undefined}>
                {pendingId === entry.id ? copy.monthly.exportPreparing : copy.downloadReport}
              </button>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
