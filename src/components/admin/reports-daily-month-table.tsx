import type { CSSProperties, ReactNode } from "react";
import { formatDayKey, type DayMonthSummary } from "@/features/reports/model";
import { dayColumnsFor, lastRunningOutstanding, type DayColumn } from "./reports-columns";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";

type Copy = Messages["reportsPage"]["monthly"];
type Column = DayColumn;

type Props = Readonly<{
  locale: string;
  copy: Copy;
  summary: DayMonthSummary;
  /** Today's day key, highlighted when it falls in the month. */
  today: string;
  /** Money columns appear only for `reports:financial`; the server does not load them otherwise. */
  includeFinancial: boolean;
  toolbar?: ReactNode;
}>;

/** Overview tab: one row per day of the month, in order, with the listed branches added together. */
export function ReportsDailyMonthTable({ locale, copy, summary, today, includeFinancial, toolbar }: Props) {
  const number = new Intl.NumberFormat(locale);
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: "SAR", maximumFractionDigits: 0 });
  const columns = dayColumnsFor(includeFinancial);
  const groups = [...new Set(columns.map((column) => column.group))];
  const groupStart = new Set(groups.map((group) => columns.find((column) => column.group === group)!.id));
  const format = (column: Column, value: number | null) => (value === null ? copy.notAvailable : column.money ? money.format(value) : number.format(value));
  const cellClass = (column: Column, value: number | null) => [
    "num",
    groupStart.has(column.id) ? "reports-group-start" : "",
    column.alert && (value ?? 0) > 0 ? "cell-overdue" : "",
  ].join(" ").trim();
  const lastRunning = lastRunningOutstanding(summary);

  return (
    <Card as="article" kind="page" span className="reports-month-panel" headClassName="reports-table-head" titleId="reports-daily-title" title={copy.dailyTitle} description={copy.dailyDescription} actions={toolbar} aria-labelledby="reports-daily-title"><div className="table-scroll" tabIndex={0} role="group" aria-labelledby="reports-daily-title">
        <table className="reports-table reports-month-table reports-days-table reports-fit-table" style={{ "--table-min-width": "0px", "--table-min-width-mobile": "1100px" } as CSSProperties}>
          <thead>
            <tr className="reports-group-row">
              <th scope="col" aria-hidden="true" />
              {groups.map((group) => (
                <th key={group} scope="colgroup" colSpan={columns.filter((column) => column.group === group).length} className="reports-group-start">{copy.groups[group]}</th>
              ))}
            </tr>
            <tr>
              <th scope="col">{copy.dayColumns.date}</th>
              {columns.map((column) => <th key={column.id} scope="col" className={cellClass(column, null)}>{copy.dayColumns[column.id]}</th>)}
            </tr>
          </thead>
          <tbody>
            {summary.rows.map((row) => {
              const isToday = row.date === today;
              return (
                <tr key={row.date} title={row.recorded ? undefined : copy.upcomingDay} className={[isToday ? "is-today" : "", row.recorded ? "" : "is-upcoming"].join(" ").trim() || undefined} aria-current={isToday ? "date" : undefined}>
                  <th scope="row" className="reports-day-cell">
                    <span className="reports-day-label">
                      <strong>{formatDayKey(row.date, locale, { day: "numeric", month: "short" })}</strong>
                      <small>{formatDayKey(row.date, locale, { weekday: "short" })}</small>
                      {isToday ? <span className="status xs no-dot tone-brand">{copy.today}</span> : null}
                    </span>
                  </th>
                  {columns.map((column) => {
                    const value = row.recorded ? column.value(row) : null;
                    return <td key={column.id} className={[cellClass(column, value), value === null ? "reports-na" : ""].join(" ").trim()}>{format(column, value)}</td>;
                  })}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">{copy.total}</th>
              {columns.map((column) => {
                const value = column.id === "runningOutstandingSar" ? lastRunning : column.value(summary.totals);
                return <td key={column.id} className={[cellClass(column, column.alert ? value : null), value === null ? "reports-na" : ""].join(" ").trim()}>{format(column, value)}</td>;
              })}
            </tr>
          </tfoot>
        </table>
      </div></Card>
  );
}
