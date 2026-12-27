import type { ContentText } from "@/features/translation/model";
import { REPORT_TIME_ZONE, formatDayKey, formatMonthKey, summarizeMonthDays, type BranchMonthRow, type DayMonthRow, type DayMonthSummary, type EmployeeMonthRow, type EmployeeRole, type ReportRow } from "@/features/reports/model";
import type { ExportCell, ExportDocument, ExportSection } from "@/features/reports/export";
import type { MonthReportData } from "@/features/reports/server";
import type { Messages } from "@/i18n/types";

/** Column definitions shared by the on-screen tables and their downloads. */

type Copy = Messages["reportsPage"]["monthly"];

// ── Daily month table ────────────────────────────────────────────────────────

export type DayGroup = "fleet" | "maintenance" | "trips" | "financial";
export type DayColumnId = Exclude<keyof Copy["dayColumns"], "date">;
export type DayFigures = DayMonthSummary["totals"] & Partial<Pick<DayMonthRow, "runningOutstandingSar">>;
export type DayColumn = Readonly<{
  id: DayColumnId;
  group: DayGroup;
  money?: boolean;
  value: (figures: DayFigures) => number | null;
  /** Highlight a non-zero value (past due, money still owed). */
  alert?: boolean;
}>;

export const DAY_COLUMNS: readonly DayColumn[] = [
  { id: "totalVehicles", group: "fleet", value: (f) => f.totalVehicles },
  { id: "operationalVehicles", group: "fleet", value: (f) => f.operationalVehicles },
  { id: "vehiclesInMaintenance", group: "fleet", value: (f) => f.vehiclesInMaintenance },
  { id: "vehiclesWithOverdueCards", group: "fleet", value: (f) => f.vehiclesWithOverdueCards, alert: true },
  { id: "openCards", group: "fleet", value: (f) => f.openCards },
  { id: "cardsOpened", group: "maintenance", value: (f) => f.cardsOpened },
  { id: "cardsClosed", group: "maintenance", value: (f) => f.cardsClosed },
  { id: "tasksCompleted", group: "maintenance", value: (f) => f.tasksCompleted },
  { id: "startedTrips", group: "trips", value: (f) => f.startedTrips },
  { id: "completedTrips", group: "trips", value: (f) => f.completedTrips },
  { id: "driversWithTrips", group: "trips", value: (f) => f.driversWithTrips },
  { id: "estimatedCostSar", group: "financial", money: true, value: (f) => f.financial?.estimatedCostSar ?? null },
  { id: "paidSar", group: "financial", money: true, value: (f) => f.financial?.paidToDateSar ?? null },
  { id: "outstandingSar", group: "financial", money: true, value: (f) => f.financial?.outstandingSar ?? null, alert: true },
  { id: "runningOutstandingSar", group: "financial", money: true, value: (f) => f.runningOutstandingSar ?? null, alert: true },
];

export const dayColumnsFor = (includeFinancial: boolean) => DAY_COLUMNS.filter((column) => includeFinancial || !column.money);

/** Running outstanding at the last recorded day: the month's figure for the totals row. */
export const lastRunningOutstanding = (summary: DayMonthSummary) => summary.rows.findLast((row) => row.recorded)?.runningOutstandingSar ?? null;

// ── Employees table ──────────────────────────────────────────────────────────

export type EmployeeGroup = "trips" | "maintenance" | "work" | "assigned";
export type EmployeeColumnId = Exclude<keyof Copy["employeeColumns"], "index" | "employee" | "role" | "branch">;
export type EmployeeColumn = Readonly<{ id: EmployeeColumnId; group: EmployeeGroup; value: (row: EmployeeMonthRow) => number | null; decimal?: boolean }>;

export const EMPLOYEE_COLUMNS: readonly EmployeeColumn[] = [
  { id: "tripsStarted", group: "trips", value: (row) => row.tripsStarted },
  { id: "tripsCompleted", group: "trips", value: (row) => row.tripsCompleted },
  { id: "tripHours", group: "trips", value: (row) => row.tripHours, decimal: true },
  { id: "cardsOpened", group: "maintenance", value: (row) => row.cardsOpened },
  { id: "cardsClosed", group: "maintenance", value: (row) => row.cardsClosed },
  { id: "maintenanceTasks", group: "maintenance", value: (row) => row.maintenanceTasks },
  { id: "workFinished", group: "work", value: (row) => row.workFinished },
  { id: "workApproved", group: "work", value: (row) => row.workApproved },
  { id: "workPending", group: "work", value: (row) => row.workPending },
  { id: "workRejected", group: "work", value: (row) => row.workRejected },
  { id: "rating", group: "work", value: (row) => row.rating, decimal: true },
  { id: "assignedCompleted", group: "assigned", value: (row) => row.assignedCompleted },
];

// ── Downloads ────────────────────────────────────────────────────────────────

export type ExportContext = Readonly<{
  copy: Copy;
  locale: string;
  month: string;
  monthLabel: string;
  generatedAt: string;
  /** The listed branches with their month figures (one section each). */
  branches: readonly BranchMonthRow[];
  supervisors: Readonly<Record<string, string>>;
  includeFinancial: boolean;
  /** Branch names in the reader's language. */
  tx: ContentText;
}>;

const generatedOf = ({ copy, generatedAt }: ExportContext) => copy.exportGenerated.replace("{time}", generatedAt);

function groupsOf<G extends string>(lead: number, groups: readonly G[], labelOf: (group: G) => string, spanOf: (group: G) => number) {
  return [{ label: "", span: lead }, ...groups.map((group) => ({ label: labelOf(group), span: spanOf(group) }))];
}

/** Heading facts every section starts with: branch, its maintenance supervisor, and the month. */
function branchFacts(context: ExportContext, branchId: string | null, branchName: string) {
  const { copy, supervisors, monthLabel } = context;
  return [
    { label: copy.exportBranch, value: branchName, icon: "branch" as const },
    { label: copy.exportSupervisor, value: (branchId && supervisors[branchId]) || copy.exportNoSupervisor, icon: "person" as const },
    { label: copy.exportMonth, value: monthLabel, icon: "calendar" as const },
  ];
}

/** The Overview's daily table as a download: a section per branch, one row per day of the month, with totals. */
export function dailyExportDocument(context: ExportContext, reportRows: readonly ReportRow[]): ExportDocument {
  const { copy, locale, month, includeFinancial, branches } = context;
  const columns = dayColumnsFor(includeFinancial);
  const groups = [...new Set(columns.map((column) => column.group))];
  const sections = branches.map((branch): ExportSection => {
    const summary = summarizeMonthDays(reportRows.filter((row) => row.branchId === branch.branchId), month);
    return {
      facts: branchFacts(context, branch.branchId, context.tx(branch.branchName)),
      table: {
        groups: groupsOf(2, groups, (group) => copy.groups[group], (group) => columns.filter((column) => column.group === group).length),
        columns: [copy.dayColumns.date, copy.exportWeekday, ...columns.map((column) => copy.dayColumns[column.id])],
        rows: summary.rows.map((row): ExportCell[] => [
          row.date,
          formatDayKey(row.date, locale, { weekday: "long" }),
          ...columns.map((column) => (row.recorded ? column.value(row) : null)),
        ]),
        footer: [copy.total, "", ...columns.map((column) => (column.id === "runningOutstandingSar" ? lastRunningOutstanding(summary) : column.value(summary.totals)))],
        moneyColumns: columns.flatMap((column, columnIndex) => (column.money ? [columnIndex + 2] : [])),
      },
    };
  });
  return { title: copy.dailyTitle, generated: generatedOf(context), fileBase: `suc-daily-${month}`, sections, empty: copy.notAvailable };
}

/** The Employees table as a download: a section per branch (and one for employees with no branch). */
export function employeesExportDocument(context: ExportContext, rows: readonly EmployeeMonthRow[], roleLabels: Record<EmployeeRole, string>): ExportDocument {
  const { copy, month, branches } = context;
  const labels = copy.employeeColumns;
  const groups = [...new Set(EMPLOYEE_COLUMNS.map((column) => column.group))];
  const parts: { branchId: string | null; name: string; rows: readonly EmployeeMonthRow[] }[] = branches.map((branch) => ({
    branchId: branch.branchId,
    name: context.tx(branch.branchName),
    rows: rows.filter((row) => row.branchId === branch.branchId),
  }));
  const unplaced = rows.filter((row) => !row.branchId || !branches.some((branch) => branch.branchId === row.branchId));
  if (unplaced.length) parts.push({ branchId: null, name: copy.noBranch, rows: unplaced });

  const sections = parts.map((part): ExportSection => ({
    facts: branchFacts(context, part.branchId, part.name),
    table: {
      groups: groupsOf(4, groups, (group) => copy.groups[group], (group) => EMPLOYEE_COLUMNS.filter((column) => column.group === group).length),
      columns: [labels.index, labels.employee, labels.role, labels.branch, ...EMPLOYEE_COLUMNS.map((column) => labels[column.id])],
      rows: part.rows.map((row, rowIndex): ExportCell[] => [
        rowIndex + 1,
        row.name,
        roleLabels[row.role],
        context.tx(row.branchName) ?? copy.noBranch,
        ...EMPLOYEE_COLUMNS.map((column) => {
          const value = column.value(row);
          if (value === null && column.id === "rating") return copy.notRated;
          return value === null ? null : column.decimal ? Math.round(value * 10) / 10 : value;
        }),
      ]),
    },
  }));
  return { title: copy.employeesTitle, generated: generatedOf(context), fileBase: `suc-employees-${month}`, sections, empty: copy.notAvailable };
}

/** What a "Download current report" click produces: the document and how to list it in the history. */
export type CurrentReport = Readonly<{
  document: ExportDocument;
  title: string;
  branchId: string | null;
  branchName: string | null;
  includesFinancial: boolean;
}>;

/** The report on screen for a tab, month and filters, from data the caller may see. */
export function currentReportDocument(input: Readonly<{
  messages: Messages;
  locale: string;
  tab: "overview" | "employees";
  month: string;
  role: EmployeeRole | null;
  now: number;
  data: MonthReportData;
  tx: ContentText;
}>): CurrentReport {
  const { messages, locale, tab, month, role, now, data, tx } = input;
  const copy = messages.reportsPage.monthly;
  const context: ExportContext = {
    copy,
    locale,
    month,
    monthLabel: formatMonthKey(month, locale),
    generatedAt: [
      new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: REPORT_TIME_ZONE }).format(now),
      new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: REPORT_TIME_ZONE }).format(now),
    ].join(" – "),
    branches: data.branchSummary.rows,
    supervisors: data.supervisors,
    includeFinancial: data.includeFinancial,
    tx,
  };
  const document = tab === "employees"
    ? employeesExportDocument(context, role ? data.employees.filter((row) => row.role === role) : data.employees, messages.navigation.roles)
    : dailyExportDocument(context, data.report.rows);
  const branchName = data.branchId ? data.branches.find((branch) => branch.id === data.branchId)?.name ?? null : null;
  return {
    document,
    title: document.title,
    branchId: data.branchId,
    branchName,
    // The employees report has no money columns.
    includesFinancial: tab === "overview" && data.includeFinancial,
  };
}
