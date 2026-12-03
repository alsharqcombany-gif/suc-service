import type { PendingAccountsResult } from "@/features/auth/account-review";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { AccountReviewControls } from "./account-review-controls";

type Props = Readonly<{ locale: Locale; messages: Messages; result: PendingAccountsResult }>;

/** Admin-only panel. The page renders it only for `accounts:review`, and the data and actions re-check it. */
export function AccountRequestsPanel({ locale, messages, result }: Props) {
  const copy = messages.accountReview;
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });

  return (
    <div className="account-requests-content">
      {!result.ok ? (
        <p className="notice tone-danger" role="alert">{copy.unavailable}</p>
      ) : result.accounts.length === 0 ? (
        <div className="empty-state centered"><strong>{copy.empty}</strong></div>
      ) : (
        <div className="table-scroll">
          <table style={{ "--table-min-width": "900px" } as React.CSSProperties}>
            <thead>
              <tr>
                <th scope="col">{copy.name}</th>
                <th scope="col">{copy.requestedRole}</th>
                <th scope="col">{copy.requestedAt}</th>
                <th scope="col">{copy.decision}</th>
              </tr>
            </thead>
            <tbody>
              {result.accounts.map((account) => (
                <tr key={account.id}>
                  <td className="cell-primary">
                    <strong>{account.fullName || "—"}</strong>
                    <small dir="ltr">{account.email}</small>
                  </td>
                  <td>{account.requestedRole ? messages.navigation.roles[account.requestedRole] : "—"}</td>
                  <td className="num">{account.requestedAt ? dateFormat.format(new Date(account.requestedAt)) : "—"}</td>
                  <td className="wrap">
                    <AccountReviewControls locale={locale} userId={account.id} requestedRole={account.requestedRole} messages={messages} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
