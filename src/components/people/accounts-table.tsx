import { Avatar } from "@/components/people/avatar";
import { initialsOf } from "@/components/admin/branch-people";
import { RecoveryCodeButton } from "@/components/developer/recovery-code";
import { SAUDI_TIME_ZONE } from "@/components/fleet/format";
import type { DeveloperAccount } from "@/features/developer/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{ locale: Locale; messages: Messages; accounts: readonly DeveloperAccount[] }>;

/**
 * The system's accounts with the button that makes a password recovery code: the Developer's Users page. An account that cannot have a code (suspended, no role, the Developer's) shows none.
 */
export function AccountsTable({ locale, messages, accounts }: Props) {
  const copy = messages.developerPage;
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: SAUDI_TIME_ZONE });
  return (
    <div className="table-scroll table-cards developer-table-wrap"><table className="developer-table developer-users-table">
      <thead><tr><th scope="col">{copy.userName}</th><th scope="col">{copy.userRole}</th><th scope="col">{copy.userStatus}</th><th scope="col">{copy.joinedAt}</th><th scope="col">{copy.lastSignIn}</th><th scope="col">{copy.recovery.column}</th></tr></thead>
      <tbody>{accounts.map((account) => {
        const statusTone = account.status === "active" ? "tone-success" : account.status === "pending" || account.status === "invited" ? "tone-warning" : account.status === "banned" ? "tone-danger" : "tone-neutral";
        return <tr key={account.id}>
          <td data-label={copy.userName}>
            <span className="excellence-person">
              <Avatar className="avatar sm" url={account.avatarUrl} fallback={initialsOf(account.name ?? account.identifier)} />
              <span className="cell-primary"><strong>{account.name ?? copy.unknownUser}</strong><small title={account.id}><bdi dir="ltr">{account.identifier}</bdi></small></span>
            </span>
          </td>
          <td data-label={copy.userRole}>{account.role ? <span className="status sm no-dot tone-info">{messages.navigation.roles[account.role]}</span> : <span className="cell-muted">{copy.console.noRole}</span>}</td>
          <td data-label={copy.userStatus}><span className={`status sm ${statusTone}`}>{copy.accountStatuses[account.status]}</span></td>
          <td data-label={copy.joinedAt} className="cell-muted">{account.createdAt ? dateFormat.format(new Date(account.createdAt)) : "—"}</td>
          <td data-label={copy.lastSignIn}>{account.lastSignInAt ? dateFormat.format(new Date(account.lastSignInAt)) : <span className="cell-muted">—</span>}</td>
          <td data-label={copy.recovery.column}>{account.status === "active" && account.role && account.role !== "developer"
            ? <RecoveryCodeButton locale={locale} messages={messages} account={{ id: account.id, name: account.name ?? copy.unknownUser, identifier: account.identifier }} />
            : <span className="cell-muted">—</span>}</td>
        </tr>;
      })}</tbody>
    </table></div>
  );
}
