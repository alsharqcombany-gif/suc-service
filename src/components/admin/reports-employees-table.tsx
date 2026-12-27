"use client";

import type { CSSProperties, ReactNode } from "react";
import type { EmployeeMonthRow, EmployeeRole } from "@/features/reports/model";
import type { Messages } from "@/i18n/types";
import { EMPLOYEE_COLUMNS, type EmployeeColumn } from "./reports-columns";
import { Card } from "@/components/layout/card";
import { useContentText } from "@/components/i18n/content-text";

type Copy = Messages["reportsPage"]["monthly"];
type Column = EmployeeColumn;
const COLUMNS = EMPLOYEE_COLUMNS;

type Props = Readonly<{
  locale: string;
  copy: Copy;
  roleLabels: Record<EmployeeRole, string>;
  rows: EmployeeMonthRow[];
  toolbar: ReactNode;
}>;

/** Employees tab: one monthly row per employee, every activity they have records for. */
export function ReportsEmployeesTable({ locale, copy, roleLabels, rows, toolbar }: Props) {
  const tx = useContentText();
  const number = new Intl.NumberFormat(locale);
  const decimal = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const groups = [...new Set(COLUMNS.map((column) => column.group))];
  const groupStart = new Set(groups.map((group) => COLUMNS.find((column) => column.group === group)!.id));
  const labels = copy.employeeColumns;
  const format = (column: Column, row: EmployeeMonthRow) => {
    const value = column.value(row);
    if (value === null) return column.id === "rating" ? <span className="cell-muted">{copy.notRated}</span> : "—";
    return column.decimal ? decimal.format(value) : number.format(value);
  };
  return (
    <Card as="article" kind="page" span className="reports-month-panel" headClassName="reports-table-head" titleId="reports-employees-title" title={copy.employeesTitle} description={copy.employeesDescription} actions={toolbar} aria-labelledby="reports-employees-title">{rows.length === 0 ? (
        <div className="empty-state centered">
          <strong>{copy.employeesEmptyTitle}</strong>
          <p>{copy.employeesEmptyDescription}</p>
        </div>
      ) : (
        <div className="table-scroll table-cards">
          <table className="reports-table reports-month-table reports-fit-table" style={{ "--table-min-width": "0px", "--table-min-width-mobile": "1100px" } as CSSProperties}>
            <thead>
              <tr className="reports-group-row">
                <th scope="col" colSpan={4} aria-hidden="true" />
                {groups.map((group) => (
                  <th key={group} scope="colgroup" colSpan={COLUMNS.filter((column) => column.group === group).length} className="reports-group-start">{copy.groups[group]}</th>
                ))}
              </tr>
              <tr>
                <th scope="col" className="reports-index">{labels.index}</th>
                <th scope="col">{labels.employee}</th>
                <th scope="col">{labels.role}</th>
                <th scope="col">{labels.branch}</th>
                {COLUMNS.map((column) => <th key={column.id} scope="col" className={`num${groupStart.has(column.id) ? " reports-group-start" : ""}`}>{labels[column.id]}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.id}>
                  <td className="num reports-index-cell">{number.format(index + 1)}</td>
                  <th scope="row" className="reports-name-cell">{row.name}</th>
                  <td data-label={labels.role}><span className="status sm">{roleLabels[row.role]}</span></td>
                  <td data-label={labels.branch}>{tx(row.branchName) ?? <span className="cell-muted">{copy.noBranch}</span>}</td>
                  {COLUMNS.map((column) => (
                    <td key={column.id} className={`num${groupStart.has(column.id) ? " reports-group-start" : ""}`} data-label={labels[column.id]}>{format(column, row)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}</Card>
  );
}
