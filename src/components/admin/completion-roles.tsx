import { fill } from "@/components/fleet/format";
import type { RoleResult } from "@/features/monitor/operations";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/** A branch's completion per role ("Driver 75% · 6 of 8"), on the branch page. */
export function CompletionRoles({ locale, messages, roles }: Readonly<{ locale: Locale; messages: Messages; roles: readonly RoleResult[] }>) {
  if (roles.length === 0) return null;
  const number = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  return (
    <span className="completion-roles">
      {roles.map((result) => (
        <span key={result.role} className="completion-role" title={fill(messages.adminDashboardReports.completionDetail, { completed: number.format(result.completed), handled: number.format(result.handled) })}>
          {messages.navigation.roles[result.role]} <strong>{percent.format((result.rate ?? 0) / 100)}</strong> <span>{fill(messages.adminDashboardReports.completionShare, { completed: number.format(result.completed), handled: number.format(result.handled) })}</span>
        </span>
      ))}
    </span>
  );
}
