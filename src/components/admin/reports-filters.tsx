"use client";

import type { Messages } from "@/i18n/types";
import type { ReportBranch, ReportFocus } from "@/features/reports/model";

type Copy = Messages["reportsPage"];

type Props = Readonly<{
  action: string;
  from: string;
  to: string;
  branchId: string | null;
  branches: ReportBranch[];
  focus: ReportFocus;
  copy: Copy;
  rangeHint: string;
  rangeAdjusted: boolean;
}>;

export function ReportsFilters({ action, from, to, branchId, branches, focus, copy, rangeHint, rangeAdjusted }: Props) {
  return (
    <div className="reports-toolbar">
      <form className="reports-filters" method="get" action={action} aria-label={copy.filtersLabel} onChange={(event) => event.currentTarget.requestSubmit()}>
        <label className="field compact">
          <span className="field-label">{copy.fromLabel}</span>
          <input type="date" name="from" defaultValue={from} max={to} required />
        </label>
        <label className="field compact">
          <span className="field-label">{copy.toLabel}</span>
          <input type="date" name="to" defaultValue={to} required />
        </label>
        <label className="field compact">
          <span className="field-label">{copy.branchLabel}</span>
          <select name="branch" defaultValue={branchId ?? ""}>
            <option value="">{copy.allBranches}</option>
            {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </select>
        </label>
        <label className="field compact">
          <span className="field-label">{copy.focusLabel}</span>
          <select name="focus" defaultValue={focus}>
            {(["general", "drivers", "workers"] as const).map((key) => <option key={key} value={key}>{copy.focuses[key]}</option>)}
          </select>
        </label>
        <button type="submit" className="btn primary">{copy.apply}</button>
      </form>
      <p className="reports-filters-hint">{rangeHint}</p>
      {rangeAdjusted ? <p className="reports-notice" role="status">{copy.rangeAdjusted}</p> : null}
    </div>
  );
}
