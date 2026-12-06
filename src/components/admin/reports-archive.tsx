"use client";

import { useMemo } from "react";
import type { ReportRow } from "@/features/reports/model";
import type { Messages } from "@/i18n/types";

type Copy = Messages["reportsPage"];
type ReportKind = "branches" | "maintenance" | "finance";
type Props = Readonly<{
  rows: ReportRow[];
  locale: string;
  from: string;
  to: string;
  includeFinancial: boolean;
  copy: Copy;
}>;

function csvCell(value: string | number | null) {
  let text = value === null ? "" : String(value);
  if (typeof value === "string" && /^[\u0000-\u0020]*[=+@\-]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function ReportsArchive({ rows, locale, from, to, includeFinancial, copy }: Props) {
  const number = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const branchCount = new Set(rows.map((row) => row.branchId)).size;
  const reports: { kind: ReportKind; title: string; description: string; status: string; columns: string[]; values: (row: ReportRow) => (string | number | null)[] }[] = [
    {
      kind: "branches",
      title: copy.previousBranchTitle,
      description: copy.previousBranchDescription.replace("{count}", number.format(branchCount)),
      status: copy.reportPastStatus,
      columns: [copy.columns.date, copy.columns.branch, copy.columns.totalVehicles, copy.columns.operationalVehicles, copy.columns.vehiclesInMaintenance, copy.columns.vehiclesWithOverdueCards, copy.columns.completedTrips, copy.columns.startedTrips],
      values: (row) => [row.date, row.branchName, row.totalVehicles, row.operationalVehicles, row.vehiclesInMaintenance, row.vehiclesWithOverdueCards, row.completedTrips, row.startedTrips],
    },
    {
      kind: "maintenance",
      title: copy.previousMaintenanceTitle,
      description: copy.previousMaintenanceDescription,
      status: copy.reportPastStatus,
      columns: [copy.columns.date, copy.columns.branch, copy.columns.openCards, copy.columns.cardsOpened, copy.columns.cardsClosed, copy.columns.tasksCompleted],
      values: (row) => [row.date, row.branchName, row.openCards, row.cardsOpened, row.cardsClosed, row.tasksCompleted],
    },
  ];

  if (includeFinancial) {
    reports.push({
      kind: "finance",
      title: copy.previousFinanceTitle,
      description: copy.previousFinanceDescription,
      status: copy.reportEstimatedStatus,
      columns: [copy.columns.date, copy.columns.branch, copy.columns.estimatedCostSar, copy.columns.paidToDateSar, copy.columns.outstandingSar],
      values: (row) => [row.date, row.branchName, row.financial?.estimatedCostSar ?? null, row.financial?.paidToDateSar ?? null, row.financial?.outstandingSar ?? null],
    });
  }

  const download = (kind: ReportKind, columns: string[], values: (row: ReportRow) => (string | number | null)[]) => {
    const content = [columns, ...rows.map(values)].map((line) => line.map(csvCell).join(",")).join("\r\n");
    const blob = new Blob(["\uFEFF", content], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `suc-${kind}-${from}-${to}.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  return (
    <section className="panel span-all reports-archive" aria-labelledby="reports-archive-title">
      <header className="panel-head">
        <div className="panel-title">
          <h2 id="reports-archive-title">{copy.previousReportsTitle}</h2>
          <p>{copy.previousReportsDescription}</p>
        </div>
      </header>
      <div className="reports-archive-list">
        {reports.map((report) => (
          <article className="reports-archive-row" key={report.kind}>
            <div className="reports-archive-copy">
              <strong>{report.title}</strong>
              <small>{report.description}</small>
            </div>
            <span className={`status sm ${report.kind === "finance" ? "tone-warning" : "tone-success"}`}>{report.status}</span>
            <button className="btn secondary" type="button" onClick={() => download(report.kind, report.columns, report.values)}>{copy.downloadReport}</button>
          </article>
        ))}
      </div>
    </section>
  );
}
