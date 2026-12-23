"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { Card } from "@/components/layout/card";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { PlusIcon, SaveIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { fill, formatters } from "@/components/fleet/format";
import { LoadMoreButton, usePagedList } from "@/components/layout/load-more";
import { moneyFormatter } from "@/components/wallet/format";
import { EntriesTable } from "@/components/wallet/entries-table";
import { SpendingDialog } from "@/components/wallet/spending-dialog";
import { linkBankAccountAction, loadMoreWalletEntries, pasteBankTextAction, unlinkBankAccountAction } from "@/features/wallet/actions";
import { BANK_NAME_MAX, entryCode, type WalletEntry, type WalletError } from "@/features/wallet/model";
import { SMS_MAX_LENGTH } from "@/features/wallet/sms";
import type { OwnAccountData } from "@/features/wallet/server";
import type { InventoryItem } from "@/features/inventory/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

const STAT_ICONS = {
  balance: "M3 6h18v12H3zM3 10h18M7 15h3",
  received: "M12 19V5M5 12l7-7 7 7",
  spent: "M12 5v14M5 12l7 7 7-7",
  needsInvoice: "M7 3h7l5 5v13H7zM14 3v6h5M10 14h6M10 17h4",
} as const;

export function SupervisorAccountWorkspace({ locale, messages, data, items, highlight }: Readonly<{
  locale: Locale;
  messages: Messages;
  data: OwnAccountData;
  items: readonly InventoryItem[];
  highlight: string | null;
}>) {
  const copy = messages.wallet;
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const money = moneyFormatter(locale);
  const [spending, setSpending] = useState<{ entry: WalletEntry | null } | null>(null);
  const [setup, setSetup] = useState<string | null>(null);
  const { totals, month } = data;
  const list = usePagedList<WalletEntry>({
    initial: data.entries.items,
    initialHasMore: data.entries.hasMore,
    version: `${totals.entries}|${totals.lastAt ?? ""}|${totals.needsInvoice}|${totals.reversed}`,
    fetchPage: (after) => after ? loadMoreWalletEntries({ scope: "own" }, after.number) : Promise.resolve({ ok: false }),
  });

  useEffect(() => {
    if (highlight) document.getElementById(`entry-${highlight}`)?.scrollIntoView({ block: "center" });
  }, [highlight]);

  const stats = [
    { key: "balance", label: copy.stats.balance, value: money(totals.balance), note: copy.stats.balanceNote, tone: totals.balance >= 0 ? "tone-brand" : "tone-danger" },
    { key: "received", label: copy.stats.received, value: money(totals.received), note: fill(copy.stats.month, { in: money(month.received), out: money(month.spent) }), tone: "tone-success" },
    { key: "spent", label: copy.stats.spent, value: money(totals.spent), note: copy.stats.allTime, tone: "tone-danger" },
    { key: "needsInvoice", label: copy.stats.needsInvoice, value: format.number(totals.needsInvoice), note: copy.stats.needsInvoiceNote, tone: totals.needsInvoice > 0 ? "tone-warning" : "tone-neutral" },
  ] as const;

  return (
    <>
      <DashboardHeader
        title={messages.navigation.supervisorPages["bank-account"]}
        description={copy.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={<button type="button" className="btn primary" onClick={() => setSpending({ entry: null })}><PlusIcon />{copy.recordCash}</button>}
      />

      <section className="stat-grid fleet-stat-grid span-all" aria-label={copy.stats.balance}>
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
        <LinkCard locale={locale} messages={messages} data={data} onLinked={(token) => { setSetup(token); router.refresh(); }} onUnlinked={() => { toast.show(copy.link.unlinked); router.refresh(); }} />
        <PasteCard messages={messages} onRecorded={(text) => { toast.show(text); router.refresh(); }} />

        <Card as="article" span title={copy.open.title} description={copy.open.description}>
          {data.open.length === 0 ? (
            <div className="empty-state centered" role="status"><strong>{copy.open.empty}</strong></div>
          ) : (
            <EntriesTable id="wallet-open" locale={locale} messages={messages} entries={data.open} highlight={highlight} cardHref={(id) => `/maintenance-cards/${id}`} onEdit={(entry) => setSpending({ entry })} />
          )}
        </Card>

        <Card as="article" span kind="page" title={copy.history.title} description={copy.history.description} id="wallet-history">
          {list.items.length === 0 ? (
            <div className="empty-state centered" role="status"><strong>{copy.history.empty}</strong></div>
          ) : (
            <>
              <EntriesTable id="wallet-history-table" locale={locale} messages={messages} entries={list.items} highlight={highlight} cardHref={(id) => `/maintenance-cards/${id}`} onEdit={(entry) => setSpending({ entry })} />
              {list.hasMore ? (
                <LoadMoreButton messages={messages} onClick={list.more} fit={list.fit} pending={list.pending} failed={list.failed}
                  shown={format.number(list.items.length)} total={format.number(Math.max(totals.entries + totals.reversed, list.items.length))} controls="wallet-history-table" />
              ) : null}
            </>
          )}
        </Card>

        <Card as="article" title={copy.messages.title}>
          {data.messages.length === 0 ? (
            <div className="empty-state centered" role="status"><strong>{copy.messages.empty}</strong></div>
          ) : (
            <ul className="wallet-messages">
              {data.messages.map((message) => (
                <li key={message.id}>
                  <span className={`status sm ${message.outcome === "recorded" ? "tone-success" : message.outcome === "unreadable" ? "tone-warning" : "tone-neutral"}`}>
                    {fill(copy.messages.outcomes[message.outcome], { code: message.entryNumber ? entryCode(message.entryNumber) : "" })}
                  </span>
                  <small>{copy.messages.via[message.via]} · {format.dateTime(message.receivedAt)}</small>
                  {message.body ? <p dir="auto">{message.body}</p> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>

      {spending ? (
        <SpendingDialog
          key={spending.entry?.id ?? "manual"}
          open
          entry={spending.entry}
          locale={locale}
          messages={messages}
          cards={data.cards}
          items={items}
          onClose={() => setSpending(null)}
          onSaved={(number, warning) => {
            setSpending(null);
            toast.show(warning ? copy.errors[warning] : fill(copy.form.done, { code: entryCode(number) }));
            router.refresh();
          }}
        />
      ) : null}
      <SetupDialog token={setup} messages={messages} onClose={() => setSetup(null)} onCopied={() => toast.show(copy.setup.copied)} />
      {toast.node}
    </>
  );
}

/** Link form when not linked; the link's state, a new phone address, and unlinking when linked. */
function LinkCard({ locale, messages, data, onLinked, onUnlinked }: Readonly<{ locale: Locale; messages: Messages; data: OwnAccountData; onLinked: (token: string) => void; onUnlinked: () => void }>) {
  const copy = messages.wallet.link;
  const format = formatters(locale);
  const link = data.link;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WalletError | null>(null);
  const [bankName, setBankName] = useState(link?.bankName ?? "");
  const [accountLast4, setAccountLast4] = useState(link?.accountLast4 ?? "");
  const [cardLast4, setCardLast4] = useState(link?.cardLast4 ?? "");
  const [editing, setEditing] = useState(false);
  const [confirm, confirmNode] = useConfirm();

  async function save(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await linkBankAccountAction({ bankName, accountLast4, cardLast4 });
      if (result.ok) { setEditing(false); onLinked(result.token); }
      else setError(result.error);
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  async function unlink() {
    if (busy || !(await confirm({ title: copy.unlink, message: copy.unlinkConfirm, confirmLabel: copy.unlink, cancelLabel: messages.fleet.common.cancel }))) return;
    setBusy(true);
    try {
      const result = await unlinkBankAccountAction();
      if (result.ok) onUnlinked();
      else setError("failed");
    } finally {
      setBusy(false);
    }
  }

  if (link && !editing) {
    return (
      <Card as="article" title={copy.linkedTitle} description={copy.description}>
        <div className="wallet-link">
          <p className="wallet-link-bank">
            <span className="status sm tone-success">{copy.linkedTitle}</span>
            <strong>{fill(copy.linkedAs, { bank: link.bankName, account: link.accountLast4 })}</strong>
            {link.cardLast4 ? <small>{fill(copy.linkedCard, { card: link.cardLast4 })}</small> : null}
          </p>
          <p className="hint">{link.lastMessageAt ? fill(copy.lastMessage, { time: format.dateTime(link.lastMessageAt) }) : copy.noMessageYet}</p>
          {error ? <p className="notice tone-danger" role="alert">{messages.wallet.errors[error]}</p> : null}
          <div className="wallet-link-actions">
            <button type="button" className="btn secondary compact" disabled={busy} onClick={() => void save()} title={copy.newAddressHint}>{copy.newAddress}</button>
            <button type="button" className="btn secondary compact" disabled={busy} onClick={() => setEditing(true)}>{messages.wallet.history.edit}</button>
            <button type="button" className="btn danger compact" disabled={busy} onClick={() => void unlink()}>{copy.unlink}</button>
          </div>
          {confirmNode}
        </div>
      </Card>
    );
  }

  return (
    <Card as="article" title={copy.title} description={copy.description}>
      <form className="fleet-form" onSubmit={(event) => void save(event)} aria-busy={busy || undefined}>
        <fieldset className="fleet-fieldset wallet-form" disabled={busy}>
          <label className="field wallet-span">
            <span className="field-label">{copy.bank} <span className="required">*</span></span>
            <input className="input" required minLength={2} maxLength={BANK_NAME_MAX} placeholder={copy.bankPlaceholder} value={bankName} onChange={(event) => setBankName(event.currentTarget.value)} aria-invalid={error === "invalidBank" || undefined} />
          </label>
          <label className="field">
            <span className="field-label">{copy.account} <span className="required">*</span></span>
            <input className="input" required inputMode="numeric" dir="ltr" maxLength={4} pattern="[0-9٠-٩]{4}" value={accountLast4} onChange={(event) => setAccountLast4(event.currentTarget.value)} aria-invalid={error === "invalidLast4" || undefined} />
          </label>
          <label className="field">
            <span className="field-label">{copy.card}</span>
            <input className="input" inputMode="numeric" dir="ltr" maxLength={4} pattern="[0-9٠-٩]{4}" value={cardLast4} onChange={(event) => setCardLast4(event.currentTarget.value)} aria-invalid={error === "invalidLast4" || undefined} />
          </label>
          <p className="hint wallet-span">{copy.cardHint}</p>
          {error ? <p className="notice tone-danger wallet-span" role="alert">{messages.wallet.errors[error]}</p> : null}
          <ModalActions className="wallet-span">
            <button className="btn primary" type="submit" aria-busy={busy || undefined}><SaveIcon />{busy ? copy.submitting : copy.submit}</button>
            {link ? <button className="btn secondary" type="button" onClick={() => setEditing(false)} disabled={busy}>{messages.wallet.form.cancel}</button> : null}
          </ModalActions>
        </fieldset>
      </form>
    </Card>
  );
}

/** Paste a bank text the phone did not forward. */
function PasteCard({ messages, onRecorded }: Readonly<{ messages: Messages; onRecorded: (text: string) => void }>) {
  const copy = messages.wallet.paste;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: string; text: string } | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setResult(null);
    try {
      const response = await pasteBankTextAction(text);
      if (!response.ok) { setResult({ tone: "tone-danger", text: messages.wallet.errors[response.error] }); return; }
      const outcome = response.result.outcome;
      const message = fill(copy.outcomes[outcome], { code: response.result.number ? entryCode(response.result.number) : "" });
      if (outcome === "recorded") { setText(""); onRecorded(message); }
      setResult({ tone: outcome === "recorded" ? "tone-success" : outcome === "unreadable" ? "tone-warning" : "tone-info", text: message });
    } catch {
      setResult({ tone: "tone-danger", text: messages.wallet.errors.failed });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card as="article" title={copy.title} description={copy.description}>
      <form className="fleet-form" onSubmit={(event) => void submit(event)} aria-busy={busy || undefined}>
        <fieldset className="fleet-fieldset" disabled={busy}>
          <textarea className="textarea" rows={4} dir="auto" required minLength={8} maxLength={SMS_MAX_LENGTH} placeholder={copy.placeholder} value={text} onChange={(event) => setText(event.currentTarget.value)} aria-label={copy.title} />
          {result ? <p className={`notice ${result.tone}`} role="status">{result.text}</p> : null}
          <ModalActions>
            <button className="btn primary" type="submit" aria-busy={busy || undefined}>{busy ? copy.submitting : copy.submit}</button>
          </ModalActions>
        </fieldset>
      </form>
    </Card>
  );
}

/** The private address (shown once) and the phone setup steps. */
function SetupDialog({ token, messages, onClose, onCopied }: Readonly<{ token: string | null; messages: Messages; onClose: () => void; onCopied: () => void }>) {
  const copy = messages.wallet.setup;
  const address = token && typeof window !== "undefined" ? `${window.location.origin}/api/bank-sms/${token}` : "";
  return (
    <FleetModal open={token !== null} onClose={onClose} titleId="wallet-setup-title" title={copy.title} description={copy.hint} wide>
      {token ? (
        <div className="wallet-setup">
          <label className="field">
            <span className="field-label">{copy.address}</span>
            <div className="wallet-address">
              <input className="input" readOnly dir="ltr" value={address} onFocus={(event) => event.currentTarget.select()} />
              <button type="button" className="btn primary compact" onClick={() => { void navigator.clipboard?.writeText(address).then(onCopied); }}>{copy.copy}</button>
            </div>
          </label>
          <p className="notice tone-warning" role="note">{copy.warning}</p>
          <div className="wallet-setup-steps">
            <section>
              <h3>{copy.androidTitle}</h3>
              <ol>{copy.androidSteps.map((step) => <li key={step}>{step}</li>)}</ol>
            </section>
            <section>
              <h3>{copy.iphoneTitle}</h3>
              <ol>{copy.iphoneSteps.map((step) => <li key={step}>{step}</li>)}</ol>
            </section>
          </div>
          <p className="hint">{copy.testHint}</p>
          <ModalActions>
            <button type="button" className="btn primary" onClick={onClose}>{copy.done}</button>
          </ModalActions>
        </div>
      ) : null}
    </FleetModal>
  );
}
