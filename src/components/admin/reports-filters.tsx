"use client";

import type { Messages } from "@/i18n/types";
import { EMPLOYEE_ROLES, type EmployeeRole, type ReportBranch, type ReportFocus, type ReportTab } from "@/features/reports/model";
import { useContentText } from "@/components/i18n/content-text";

type Copy = Messages["reportsPage"];

type Props = Readonly<{
  action: string;
  tab: ReportTab;
  month: string;
  branchId: string | null;
  branches: ReportBranch[];
  /** Offered on the Overview tab only. */
  focus?: ReportFocus;
  /** Offered on the Employees tab only (undefined hides the field; null = all roles). */
  role?: EmployeeRole | null;
  roleLabels?: Record<EmployeeRole, string>;
  copy: Copy;
}>;

/** Branch, report focus (Overview) and role (Employees) filters within the selected month; submitted as a GET form. */
export function ReportsFilters({ action, tab, month, branchId, branches, focus, role, roleLabels, copy }: Props) {
  const tx = useContentText();
  return (
    <div className="reports-toolbar">
      <form className="reports-filters" method="get" action={action} aria-label={copy.filtersLabel} onChange={(event) => event.currentTarget.requestSubmit()}>
        <input type="hidden" name="tab" value={tab} />
        <input type="hidden" name="month" value={month} />
        <label className="field compact">
          <span className="field-label">{copy.branchLabel}</span>
          <select name="branch" defaultValue={branchId ?? ""}>
            <option value="">{copy.allBranches}</option>
            {branches.map((branch) => <option key={branch.id} value={branch.id}>{tx(branch.name)}</option>)}
          </select>
        </label>
        {focus ? (
          <label className="field compact">
            <span className="field-label">{copy.focusLabel}</span>
            <select name="focus" defaultValue={focus}>
              {(["general", "drivers", "workers"] as const).map((key) => <option key={key} value={key}>{copy.focuses[key]}</option>)}
            </select>
          </label>
        ) : null}
        {role !== undefined && roleLabels ? (
          <label className="field compact">
            <span className="field-label">{copy.monthly.roleLabel}</span>
            <select name="role" defaultValue={role ?? ""}>
              <option value="">{copy.monthly.allRoles}</option>
              {EMPLOYEE_ROLES.map((key) => <option key={key} value={key}>{roleLabels[key]}</option>)}
            </select>
          </label>
        ) : null}
      </form>
    </div>
  );
}
