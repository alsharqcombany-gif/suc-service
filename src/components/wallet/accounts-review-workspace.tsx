"use client";

import { useEffect, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "@/components/offline/router";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { Card } from "@/components/layout/card";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, WarningIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { fill, formatters } from "@/components/fleet/format";
import { LoadMoreButton, usePagedList } from "@/components/layout/load-more";
import { moneyFormatter, riyadhMonth } from "@/components/wallet/format";
import { EntriesTable } from "@/components/wallet/entries-table";
import { loadMoreWalletEntries, reverseWalletEntryAction } from "@/features/wallet/actions";
import { REASON_MAX, entryCode, type WalletEntry, type WalletError } from "@/features/wallet/model";
import type { AccountsReviewData } from "@/features/wallet/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

const STAT_ICONS = {
  received: "M12 19V5M5 12l7-7 7 7",
  spent: "M12 5v14M5 12l7 7 7-7",
  balance: "M3 6h18v12H3zM3 10h18M7 15h3",
  needsInvoice: "M7 3h7l5 5v13H7zM14 3v6h5M10 14h6M10 17h4",
} as const;

/** The Admin's view of every Maintenance Supervisor's bank account (Vault › Supervisor accounts, `wallet:review`). */
export function AccountsReviewWorkspace({ locale, messages, data, tabs, highlight }: Readonly<{
  locale: Locale;
  messages: Messages;
  data: AccountsReviewData;
  tabs: ReactNode;
  highlight: string | null;
}>) {
  const tx = useContentText();
  const copy = messages.wallet.review;
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const money = moneyFormatter(locale);
  const [reversing, setReversing] = useState<WalletEntry | null>(null);
  const [navigating, startNavigation] = useTransition();
  const { all, filters } = data;
  const list = usePagedList<WalletEntry>({
    initial: data.entries.items,
    initialHasMore: data.entries.hasMore,
    version: `${all.entries}|${all.lastAt ?? ""}|${all.reversed}|${all.needsInvoice}`,
    fetchPage: (after) => after ? loadMoreWalletEntries({ scope: "review", userId: filters.userId, month: filters.month }, after.number) : Promise.resolve({ ok: false }),
  });

  useEffect(() => {
    if (highlight) document.getElementById(`entry-${highlight}`)?.scrollIntoView({ block: "center" });
  }, [highlight]);

  function applyFilters(next: Readonly<{ userId: string | null; month: string | null }>) {
    const params = new URLSearchParams({ tab: "accounts" });
    if (next.userId) params.set("supervisor", next.userId);
    if (next.month) params.set("month", next.month);
    startNavigation(() => router.push(`/vault?${params.toString()}`));
  }

  const stats = [
    { key: "received", label: copy.stats.received, value: money(all.received), note: fill(messages.wallet.stats.month, { in: money(data.monthAll.received), out: money(data.monthAll.spent) }), tone: "tone-success" },
    { key: "spent", label: copy.stats.spent, value: money(all.spent), note: messages.wallet.stats.allTime, tone: "tone-danger" },
    { key: "balance", label: copy.stats.balance, value: money(all.balance), note: messages.wallet.stats.balanceNote, tone: "tone-brand" },
    { key: "needsInvoice", label: copy.stats.needsInvoice, value: format.number(all.needsInvoice), note: messages.wallet.stats.needsInvoiceNote, tone: all.needsInvoice > 0 ? "tone-warning" : "tone-neutral" },
  ] as const;

  return (
    <>
      <DashboardHeader title={messages.navigation.adminPages.vault} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />
      {tabs}
      <section className="stat-grid fleet-stat-grid span-all" aria-label={copy.accountsTab}>
        {stats.map((stat) => (
          <article className={`stat-card with-icon ${stat.tone}`} key={stat.key}>
            <span className="icon-tile" aria-hidden="true"><svg viewBox="0 0 24 24"><path d={STAT_ICONS[stat.key]} /></svg></span>
            <span className="stat-label">{stat.label}</span>
            <strong className="stat-value" dir={stat.key === "needsInvoice" ? undefined : "ltr"}>{stat.value}</strong>
            <small className="vault-stat-note">{stat.note}</small>
          </article>
        ))}
      </section>

      <section className="content-grid">
        <Card as="article" span title={copy.table.title} description={copy.table.description}>
          {data.rows.length === 0 ? (
            <div className="empty-state centered" role="status"><strong>{copy.table.empty}</strong></div>
          ) : (
            <div className="table-scroll table-cards">
              <table style={{ ["--table-min-width" as string]: "1080px" }}>
                <thead>
                  <tr>
                    <th scope="col">{copy.table.columns.supervisor}</th>
                    <th scope="col">{copy.table.columns.link}</th>
                    <th scope="col" className="num">{copy.table.columns.received}</th>
                    <th scope="col" className="num">{copy.table.columns.spent}</th>
                    <th scope="col" className="num">{copy.table.columns.balance}</th>
                    <th scope="col" className="num">{copy.table.columns.month}</th>
                    <th scope="col" className="num">{copy.table.columns.needsInvoice}</th>
                    <th scope="col">{messages.wallet.history.columns.actions}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row) => (
                    <tr key={row.userId} className={filters.userId === row.userId ? "is-highlighted" : undefined}>
                      <td className="vehicle-name"><span className="cell-primary"><strong>{row.name}</strong>{row.branchName ? <small>{tx(row.branchName)}</small> : null}</span></td>
                      <td data-label={copy.table.columns.link}>
                        {row.linked ? (
                          <span className="cell-primary">
                            <span className="status sm tone-success">{fill(copy.table.linked, { bank: row.linked.bankName, account: row.linked.accountLast4 })}</span>
                            {row.linked.lastMessageAt ? <small>{fill(messages.wallet.link.lastMessage, { time: format.dateTime(row.linked.lastMessageAt) })}</small> : null}
                          </span>
                        ) : <span className="status sm tone-neutral">{copy.table.notLinked}</span>}
                      </td>
                      <td className="num vault-amount is-in" data-label={copy.table.columns.received} dir="ltr">{money(row.totals.received)}</td>
                      <td className="num vault-amount is-out" data-label={copy.table.columns.spent} dir="ltr">{money(row.totals.spent)}</td>
                      <td className="num" data-label={copy.table.columns.balance} dir="ltr"><strong>{money(row.totals.balance)}</strong></td>
                      <td className="num" data-label={copy.table.columns.month} dir="ltr">{money(row.month.received)} / {money(row.month.spent)}</td>
                      <td className="num" data-label={copy.table.columns.needsInvoice}>
                        {row.totals.needsInvoice > 0 ? <span className="status sm tone-warning">{format.number(row.totals.needsInvoice)}</span> : <span className="cell-muted">0</span>}
                      </td>
                      <td data-label={messages.wallet.history.columns.actions}>
                        <button type="button" className="btn secondary compact" onClick={() => applyFilters({ userId: row.userId, month: filters.month })}>{copy.table.showEntries}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={2}>{copy.table.total}</th>
                    <td className="num" dir="ltr">{money(all.received)}</td>
                    <td className="num" dir="ltr">{money(all.spent)}</td>
                    <td className="num" dir="ltr"><strong>{money(all.balance)}</strong></td>
                    <td className="num" dir="ltr">{money(data.monthAll.received)} / {money(data.monthAll.spent)}</td>
                    <td className="num">{format.number(all.needsInvoice)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </Card>

        <Card as="article" span kind="page" title={copy.entries.title} description={copy.entries.description} aria-busy={navigating || undefined}>
          <div className="fleet-filters">
            <label className="field compact">
              {copy.entries.supervisor}
              <select className="select" value={filters.userId ?? ""} onChange={(event) => applyFilters({ userId: event.currentTarget.value || null, month: filters.month })}>
                <option value="">{copy.entries.all}</option>
                {data.rows.map((row) => <option key={row.userId} value={row.userId}>{row.name}</option>)}
              </select>
            </label>
            <label className="field compact">
              {copy.entries.month}
              <input className="input" type="month" min="2020-01" max={riyadhMonth()} value={filters.month ?? ""} onChange={(event) => applyFilters({ userId: filters.userId, month: event.currentTarget.value || null })} />
            </label>
            <span className="fleet-result-count" aria-live="polite">{fill(messages.wallet.history.shown, { count: format.number(list.items.length) })}</span>
          </div>
          {list.items.length === 0 ? (
            <div className="empty-state centered" role="status"><strong>{messages.wallet.history.empty}</strong></div>
          ) : (
            <>
              <EntriesTable id="wallet-review-table" locale={locale} messages={messages} entries={list.items} showSupervisor highlight={highlight} cardHref={(id) => `/cards/${id}`} onReverse={setReversing} />
              {list.hasMore ? <LoadMoreButton messages={messages} onClick={list.more} fit={list.fit} pending={list.pending} failed={list.failed} controls="wallet-review-table" /> : null}
            </>
          )}
        </Card>
      </section>

      <ReverseDialog entry={reversing} locale={locale} messages={messages} onClose={() => setReversing(null)} onDone={(number) => { setReversing(null); toast.show(fill(copy.reverse.done, { code: entryCode(number) })); router.refresh(); }} />
      {toast.node}
    </>
  );
}

function ReverseDialog({ entry, locale, messages, onClose, onDone }: Readonly<{ entry: WalletEntry | null; locale: Locale; messages: Messages; onClose: () => void; onDone: (number: number) => void }>) {
  const tx = useContentText();
  const copy = messages.wallet.review.reverse;
  const money = moneyFormatter(locale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WalletError | null>(null);
  const [reason, setReason] = useState("");

  function close() {
    if (busy) return;
    setError(null);
    setReason("");
    onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !entry) return;
    setBusy(true);
    setError(null);
    try {
      const result = await reverseWalletEntryAction({ entryId: entry.id, reason });
      if (result.ok) { setReason(""); onDone(result.number); }
      else setError(result.error);
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <FleetModal open={entry !== null} onClose={close} titleId="wallet-reverse-title" title={fill(copy.title, { code: entry ? entryCode(entry.number) : "" })} description={copy.hint} busy={busy} icon={<WarningIcon />} tone="danger">
      {entry ? (
        <form className="fleet-form" onSubmit={submit} aria-busy={busy || undefined}>
          <fieldset className="fleet-fieldset" disabled={busy}>
            <p className="notice" role="status">
              <strong dir="ltr">{entry.direction === "in" ? "+" : "−"}{money(entry.amount)}</strong> · {entry.supervisor}
              {entry.description ? ` — ${tx(entry.description)}` : entry.counterparty ? ` — ${entry.counterparty}` : ""}
            </p>
            <label className="field">
              <span className="field-label">{copy.reason} <span className="required">*</span></span>
              <textarea className="textarea" rows={3} required minLength={2} maxLength={REASON_MAX} placeholder={copy.reasonPlaceholder} value={reason} onChange={(event) => setReason(event.currentTarget.value)} aria-invalid={error === "invalidReason" || undefined} />
            </label>
            {error ? <p className="notice tone-danger" role="alert">{messages.wallet.errors[error]}</p> : null}
            <ModalActions>
              <button className="btn danger" type="submit" aria-busy={busy || undefined}><WarningIcon />{busy ? copy.submitting : copy.submit}</button>
              <button className="btn secondary" type="button" onClick={close} disabled={busy}><CancelIcon />{copy.cancel}</button>
            </ModalActions>
          </fieldset>
        </form>
      ) : null}
    </FleetModal>
  );
}
