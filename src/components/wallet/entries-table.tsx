"use client";

import Link from "next/link";
import { fill, formatters } from "@/components/fleet/format";
import { PhotoPreview } from "@/components/media/photo-preview";
import { moneyFormatter } from "@/components/wallet/format";
import { entryCode, needsInvoice, type WalletEntry } from "@/features/wallet/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

/**
 * Account entries as a table (cards on phones): the supervisor's own history and the Admin's review.
 * `onEdit`: the supervisor's purpose/invoice dialog; `onReverse`: the Admin's reversal; `showSupervisor`
 * adds the person's name. `highlight`: the entry a notification opened.
 */
export function EntriesTable({ id, locale, messages, entries, showSupervisor, highlight, cardHref, onEdit, onReverse }: Readonly<{
  id: string;
  locale: Locale;
  messages: Messages;
  entries: readonly WalletEntry[];
  showSupervisor?: boolean;
  highlight?: string | null;
  cardHref: (cardId: string) => string;
  onEdit?: (entry: WalletEntry) => void;
  onReverse?: (entry: WalletEntry) => void;
}>) {
  const tx = useContentText();
  const copy = messages.wallet.history;
  const format = formatters(locale);
  const money = moneyFormatter(locale);
  return (
    <div className="table-scroll table-cards" id={id}>
      <table className="wallet-entries-table" style={{ ["--table-min-width" as string]: showSupervisor ? "1180px" : "1020px" }}>
        <thead>
          <tr>
            <th scope="col">{copy.columns.code}</th>
            {showSupervisor ? <th scope="col">{copy.supervisor}</th> : null}
            <th scope="col">{copy.columns.date}</th>
            <th scope="col" className="num">{copy.columns.amount}</th>
            <th scope="col">{copy.columns.details}</th>
            <th scope="col">{copy.columns.purpose}</th>
            <th scope="col">{copy.columns.invoice}</th>
            <th scope="col">{copy.columns.actions}</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => {
            const open = needsInvoice(entry);
            const rowClass = [entry.reversed ? "vault-row-reversed" : "", highlight === entry.id ? "is-highlighted" : ""].filter(Boolean).join(" ");
            return (
              <tr key={entry.id} id={`entry-${entry.id}`} className={rowClass || undefined}>
                <td className="vehicle-name">
                  <span className="cell-primary">
                    <strong>{entryCode(entry.number)}</strong>
                    <small>{messages.wallet.history.origins[entry.origin]}</small>
                  </span>
                </td>
                {showSupervisor ? (
                  <td data-label={copy.supervisor}><span className="cell-primary"><strong>{entry.supervisor}</strong>{entry.branchName ? <small>{tx(entry.branchName)}</small> : null}</span></td>
                ) : null}
                <td data-label={copy.columns.date}>{format.dateTime(entry.occurredAt)}</td>
                <td className={`num vault-amount ${entry.direction === "in" ? "is-in" : "is-out"}`} data-label={copy.columns.amount} dir="ltr">
                  {entry.direction === "in" ? "+" : "−"}{money(entry.amount)}
                </td>
                <td data-label={copy.columns.details} className="vault-purpose">
                  <span className="cell-primary">
                    <strong>{tx(entry.description) ?? entry.counterparty ?? (entry.direction === "in" ? copy.in : copy.out)}</strong>
                    {entry.description && entry.counterparty ? <small>{entry.counterparty}</small> : null}
                    {entry.reference ? <small dir="ltr">{entry.reference}</small> : null}
                    {entry.messageText ? (
                      <details className="wallet-message"><summary>{copy.message}</summary><p dir="auto">{entry.messageText}</p></details>
                    ) : null}
                    {entry.reversed ? <small className="vault-hint-danger">{fill(copy.reversedBy, { name: entry.reversed.by, reason: tx(entry.reversed.reason) })}</small> : null}
                  </span>
                </td>
                <td data-label={copy.columns.purpose}>
                  <span className="fleet-badges">
                    {entry.reversed ? <span className="status sm tone-info">{copy.reversed}</span> : null}
                    {entry.direction === "in" ? <span className="status sm tone-success">{copy.in}</span>
                      : entry.category ? <span className="status sm tone-neutral">{messages.wallet.categories[entry.category]}</span>
                      : <span className="status sm tone-warning">{copy.unclassified}</span>}
                    {entry.card ? <Link className="status xs no-dot tone-info" href={cardHref(entry.card.id)}>{fill(copy.card, { number: entry.card.number })}</Link> : null}
                  </span>
                </td>
                <td data-label={copy.columns.invoice}>
                  {entry.invoiceUrl ? <PhotoPreview messages={messages} photos={[{ src: entry.invoiceUrl, alt: `${copy.columns.invoice} ${entryCode(entry.number)}` }]} index={0} label={copy.viewInvoice} />
                    : entry.direction === "out" ? <span className={open ? "status sm tone-warning" : "cell-muted"}>{copy.noInvoice}</span> : <span className="cell-muted">—</span>}
                </td>
                <td data-label={copy.columns.actions}>
                  {onEdit && entry.direction === "out" && !entry.reversed ? (
                    <button type="button" className={`btn compact ${open ? "primary" : "secondary"}`} onClick={() => onEdit(entry)}>{open ? messages.wallet.open.add : copy.edit}</button>
                  ) : onReverse && !entry.reversed ? (
                    <button type="button" className="btn secondary compact" onClick={() => onReverse(entry)}>{messages.wallet.review.reverse.action}</button>
                  ) : <span className="cell-muted">—</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
