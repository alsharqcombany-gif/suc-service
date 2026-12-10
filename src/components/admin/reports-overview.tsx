import type { ReactNode } from "react";
import type { BranchMonthSummary, EmployeeMonthRow } from "@/features/reports/model";
import type { Messages } from "@/i18n/types";

type Copy = Messages["reportsPage"]["monthly"];
type Stat = Readonly<{ label: string; value: string; icon: string; tone: string }>;

type Props = Readonly<{
  locale: string;
  copy: Copy;
  summary: BranchMonthSummary;
  employees: readonly EmployeeMonthRow[];
  /** Daily details and downloads, shown after the summary. */
  children: ReactNode;
}>;

/** Overview tab: the month at a glance for the listed branches and their employees. */
export function ReportsOverview({ locale, copy, summary, employees, children }: Props) {
  const number = new Intl.NumberFormat(locale);
  const { totals } = summary;
  const k = copy.kpis;

  const stats: Stat[] = [
    { label: k.vehicles, value: number.format(totals.totalVehicles), icon: "M3 10h18v9H3zM5 10l2-6h10l2 6", tone: "tone-brand" },
    { label: k.openCards, value: number.format(totals.openCards), icon: "M6 3h9l4 4v14H6zM9 12h7M9 16h7", tone: "tone-warning" },
    { label: k.tripsCompleted, value: number.format(totals.completedTrips), icon: "M5 12l4 4L19 6", tone: "tone-success" },
    { label: k.employees, value: number.format(employees.length), icon: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 12 0v1M16 3.5a4 4 0 0 1 0 7M22 21v-1a6 6 0 0 0-4-5.6", tone: "tone-info" },
  ];

  return (
    <>
      <section className="stat-grid fleet-stat-grid span-all" aria-label={copy.overviewTitle}>
        {stats.map((stat) => (
          <article className={`stat-card with-icon ${stat.tone}`} key={stat.label}>
            <span className="icon-tile" aria-hidden="true"><svg viewBox="0 0 24 24"><path d={stat.icon} /></svg></span>
            <span className="stat-label">{stat.label}</span>
            <strong className="stat-value">{stat.value}</strong>
          </article>
        ))}
      </section>

      {children}
    </>
  );
}
