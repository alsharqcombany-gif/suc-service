"use client";

import { useState, useTransition } from "react";
import { deleteSavedReport, downloadSavedReport } from "@/features/reports/actions";
import { formatMonthKey, type EmployeeRole } from "@/features/reports/model";
import type { ReportDownloadEntry, ReportHistoryResult } from "@/features/reports/server";
import type { Direction } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { printReport } from "./reports-print";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { fill } from "@/components/fleet/format";
import { TrashIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { Card } from "@/components/layout/card";
import { useViewOnly } from "@/components/layout/view-only";
import { useContentText } from "@/components/i18n/content-text";

type Props = Readonly<{
  copy: Messages["reportsPage"];
  cancelLabel: string;
  roleLabels: Record<EmployeeRole, string>;
  locale: string;
  dir: Direction;
  history: ReportHistoryResult;
}>;

/** "Previous reports": the reports this person downloaded, newest first; each prints again exactly as it was, or is deleted. */
export function ReportsHistory({ copy, cancelLabel, roleLabels, locale, dir, history }: Props) {
  const tx = useContentText();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [failed, setFailed] = useState<Readonly<{ id: string; message: string }> | null>(null);
  const [confirm, confirmNode] = useConfirm();
  const toast = useToast();
  const viewOnly = useViewOnly();
  const busy = pendingId !== null || deletingId !== null;
  const [, startTransition] = useTransition();
  const when = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Riyadh" });

  const download = (entry: ReportDownloadEntry) => {
    setPendingId(entry.id);
    setFailed(null);
    startTransition(async () => {
      const result = await downloadSavedReport(entry.id).catch(() => ({ ok: false as const }));
      setPendingId(null);
      if (!result.ok) {
        setFailed({ id: entry.id, message: copy.historyFailed });
        return;
      }
      printReport(result.document, locale, dir);
    });
  };

  const scope = (entry: ReportDownloadEntry) => [
    copy.monthly.tabs[entry.tab],
    formatMonthKey(entry.month, locale),
    tx(entry.branchName) ?? copy.historyAllBranches,
    entry.employeeRole && entry.employeeRole in roleLabels ? roleLabels[entry.employeeRole as EmployeeRole] : null,
  ].filter(Boolean).join(" · ");

  const remove = async (entry: ReportDownloadEntry) => {
    if (!(await confirm({ title: copy.historyDeleteTitle, message: fill(copy.historyDeleteMessage, { title: entry.title, scope: scope(entry) }), confirmLabel: copy.historyDelete, cancelLabel }))) return;
    setDeletingId(entry.id);
    setFailed(null);
    startTransition(async () => {
      const result = await deleteSavedReport(entry.id).catch(() => ({ ok: false }));
      setDeletingId(null);
      if (result.ok) toast.show(copy.historyDeleted);
      else setFailed({ id: entry.id, message: copy.historyDeleteFailed });
    });
  };

  return (
    <>
    <Card kind="page" span className="reports-archive" titleId="reports-archive-title" title={copy.previousReportsTitle} description={copy.previousReportsDescription} aria-labelledby="reports-archive-title">{!history.ok ? (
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
              {failed?.id === entry.id ? <small className="reports-download-notice" role="alert">{failed.message}</small> : null}
              <div className="reports-archive-actions">
                <button className="btn secondary" type="button" onClick={() => download(entry)} disabled={busy} aria-busy={pendingId === entry.id || undefined}>
                  {pendingId === entry.id ? copy.monthly.exportPreparing : copy.downloadReport}
                </button>
                {viewOnly ? null : (
                  <button className="btn danger" type="button" onClick={() => void remove(entry)} disabled={busy} aria-busy={deletingId === entry.id || undefined}>
                    <TrashIcon />{deletingId === entry.id ? copy.historyDeleting : copy.historyDelete}
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}</Card>
    {confirmNode}
    {toast.node}
    </>
  );
}
