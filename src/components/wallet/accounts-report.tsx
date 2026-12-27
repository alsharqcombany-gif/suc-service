import { UserText } from "@/components/i18n/content-text";
import Link from "next/link";
import { Card } from "@/components/layout/card";
import { formatters } from "@/components/fleet/format";
import { moneyFormatter } from "@/components/wallet/format";
import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { loadAccountsReview, reportWalletError, type AccountsReviewData } from "@/features/wallet/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Reports › Supervisor accounts (2026-12-22): what each Maintenance Supervisor received and spent in
 * the month, by purpose. Money: `reports:financial` and `wallet:review`, checked here on the server.
 */
export async function AccountsReport({ locale, messages, month }: Readonly<{ locale: Locale; messages: Messages; month: string }>) {
  const copy = messages.wallet.report;
  const auth = await authorize("reports:view", { readOnly: true });
  const allowed = auth.ok && hasPermission(auth.user.role, "reports:financial") && hasPermission(auth.user.role, "wallet:review");
  let data: AccountsReviewData | null = null;
  if (allowed) {
    data = await loadAccountsReview(month, { userId: null, month }).catch((error: unknown) => { reportWalletError("report", error); return null; });
  }
  if (!data) {
    return <TranslatedContent locale={locale}><Card as="article" span><div className="empty-state centered" role="alert"><strong>{allowed ? messages.wallet.loadError : messages.wallet.errors.forbidden}</strong></div></Card></TranslatedContent>;
  }
  const money = moneyFormatter(locale);
  const format = formatters(locale);
  const rows = data.rows.filter((row) => row.month.entries > 0 || row.month.reversed > 0);
  const total = data.monthAll;
  return (
    <TranslatedContent locale={locale}>
      <Card as="article" span kind="page" title={copy.title} description={copy.description}>
        {rows.length === 0 ? (
          <div className="empty-state centered" role="status"><strong>{copy.empty}</strong></div>
        ) : (
          <div className="table-scroll table-cards">
            <table style={{ ["--table-min-width" as string]: "1120px" }}>
              <thead>
                <tr>
                  <th scope="col">{copy.columns.supervisor}</th>
                  <th scope="col" className="num">{copy.columns.received}</th>
                  <th scope="col" className="num">{copy.columns.spent}</th>
                  <th scope="col" className="num">{copy.columns.cards}</th>
                  <th scope="col" className="num">{copy.columns.parts}</th>
                  <th scope="col" className="num">{copy.columns.other}</th>
                  <th scope="col" className="num">{copy.columns.unclassified}</th>
                  <th scope="col" className="num">{copy.columns.needsInvoice}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.userId}>
                    <td className="vehicle-name">
                      <span className="cell-primary">
                        <Link href={`/vault?tab=accounts&supervisor=${encodeURIComponent(row.userId)}&month=${month}`}><strong>{row.name}</strong></Link>
                        {row.branchName ? <small><UserText text={row.branchName} /></small> : null}
                      </span>
                    </td>
                    <td className="num vault-amount is-in" data-label={copy.columns.received} dir="ltr">{money(row.month.received)}</td>
                    <td className="num vault-amount is-out" data-label={copy.columns.spent} dir="ltr">{money(row.month.spent)}</td>
                    <td className="num" data-label={copy.columns.cards} dir="ltr">{money(row.month.spentCards)}</td>
                    <td className="num" data-label={copy.columns.parts} dir="ltr">{money(row.month.spentParts)}</td>
                    <td className="num" data-label={copy.columns.other} dir="ltr">{money(row.month.spentOther)}</td>
                    <td className="num" data-label={copy.columns.unclassified} dir="ltr">{money(row.month.spentUnclassified)}</td>
                    <td className="num" data-label={copy.columns.needsInvoice}>{format.number(row.month.needsInvoice)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{copy.total}</th>
                  <td className="num" dir="ltr">{money(total.received)}</td>
                  <td className="num" dir="ltr">{money(total.spent)}</td>
                  <td className="num" dir="ltr">{money(total.spentCards)}</td>
                  <td className="num" dir="ltr">{money(total.spentParts)}</td>
                  <td className="num" dir="ltr">{money(total.spentOther)}</td>
                  <td className="num" dir="ltr">{money(total.spentUnclassified)}</td>
                  <td className="num">{format.number(total.needsInvoice)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>
    </TranslatedContent>
  );
}
