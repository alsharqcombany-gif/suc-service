"use client";

import { OnDeviceRows } from "@/components/offline/on-device";
import { useOffline } from "@/components/offline/offline-provider";
import { useRefresh } from "@/components/offline/use-local";
import { isUnsent } from "@/features/offline/model";
import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "@/components/offline/router";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { Card } from "@/components/layout/card";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions, ModalTabPanel, ModalTabs } from "@/components/fleet/modal";
import { CancelIcon, PlusIcon, SaveIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { fill, formatters } from "@/components/fleet/format";
import { LoadMoreButton, usePagedList } from "@/components/layout/load-more";
import { moneyFormatter } from "@/components/wallet/format";
import { EntriesTable } from "@/components/wallet/entries-table";
import { SpendingDialog } from "@/components/wallet/spending-dialog";
import { linkBankAccountAction, loadMoreWalletEntries, pasteBankTextAction, unlinkBankAccountAction } from "@/features/wallet/actions";
import { BANK_NAME_MAX, entryCode, type BankLink, type WalletEntry, type WalletError } from "@/features/wallet/model";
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

/** The page's icon in the sidebar (app-shell.tsx). */
function BankIcon() { return <svg viewBox="0 0 24 24"><path d="M3 10 12 4l9 6" /><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18" /></svg>; }
function LinkIcon() { return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3.2-3.2a4.5 4.5 0 0 0-6.4-6.4L12 5.6" /><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3.2 3.2a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" /></svg>; }

type ManageTab = "link" | "paste" | "messages";

/**
 * My bank account (flow from the user's mock-up, 2026-12-27, drawn with the system's own cards, as on the Vault and
 * Inventory pages). Before linking: one card that invites to link. Once linked: the summary, then the account history.
 * Spending waiting for an invoice appears only when there is some; the link, the pasted message and the last messages
 * are in the "Manage link" dialog. Records kept from before an unlink stay visible under the invitation.
 */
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
  const refresh = useRefresh();
  const offline = useOffline();
  // Not in the balance until they reach the system.
  const waiting = (offline?.state.ops ?? []).filter((op) => op.kind.startsWith("wallet.") && isUnsent(op)).map((op) => ({ id: op.id, title: op.label ?? "", time: format.dateTime(new Date(op.capturedAt).toISOString()) }));
  const [spending, setSpending] = useState<{ entry: WalletEntry | null } | null>(null);
  const [setup, setSetup] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  const [managing, setManaging] = useState(false);
  const { totals } = data;
  const linked = data.link !== null;
  const showAccount = linked || data.entries.items.length > 0;
  const list = usePagedList<WalletEntry>({
    initial: data.entries.items,
    initialHasMore: data.entries.hasMore,
    version: `${totals.entries}|${totals.lastAt ?? ""}|${totals.needsInvoice}|${totals.reversed}`,
    fetchPage: (after) => after ? loadMoreWalletEntries({ scope: "own" }, after.number) : Promise.resolve({ ok: false }),
  });

  useEffect(() => {
    if (highlight) document.getElementById(`entry-${highlight}`)?.scrollIntoView({ block: "center" });
  }, [highlight]);

  function onLinked(token: string) {
    setLinking(false);
    setManaging(false);
    setSetup(token);
    router.refresh();
  }

  const stats = [
    { key: "balance", label: copy.stats.balance, value: money(totals.balance), note: copy.stats.balanceNote, tone: totals.balance >= 0 ? "tone-brand" : "tone-danger" },
    { key: "received", label: copy.stats.received, value: money(totals.received), note: copy.stats.allTime, tone: "tone-success" },
    { key: "spent", label: copy.stats.spent, value: money(totals.spent), note: copy.stats.allTime, tone: "tone-danger" },
    { key: "needsInvoice", label: copy.stats.needsInvoice, value: format.number(totals.needsInvoice), note: copy.stats.needsInvoiceNote, tone: totals.needsInvoice > 0 ? "tone-warning" : "tone-neutral" },
  ] as const;

  return (
    <>
      <DashboardHeader
        title={messages.navigation.supervisorPages["bank-account"]}
        description={linked ? copy.overview : copy.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={showAccount ? <button type="button" className="btn primary" onClick={() => setSpending({ entry: null })}><PlusIcon />{copy.recordCash}</button> : undefined}
      />

      <OnDeviceRows rows={waiting} />

      {linked ? null : (
        <section className="content-grid">
          <Card as="article" span>
            <div className="empty-state centered wallet-connect">
              <span className="icon-tile lg" aria-hidden="true"><BankIcon /></span>
              <strong>{copy.connect.title}</strong>
              <p>{copy.connect.description}</p>
              <button type="button" className="btn primary" onClick={() => setLinking(true)}><LinkIcon />{copy.connect.action}</button>
            </div>
          </Card>
        </section>
      )}

      {showAccount ? (
        <>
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
            {data.open.length > 0 ? (
              <Card as="article" span title={copy.open.title} description={copy.open.description}>
                <EntriesTable id="wallet-open" locale={locale} messages={messages} entries={data.open} highlight={highlight} cardHref={(id) => `/maintenance-cards/${id}`} onEdit={(entry) => setSpending({ entry })} />
              </Card>
            ) : null}

            <Card
              as="article"
              span
              kind="page"
              id="wallet-history"
              title={copy.history.title}
              description={copy.history.description}
              actions={linked ? <button type="button" className="btn secondary compact" onClick={() => setManaging(true)}><LinkIcon />{copy.manage.title}</button> : undefined}
            >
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
          </section>
        </>
      ) : null}

      <FleetModal open={linking} onClose={() => setLinking(false)} titleId="wallet-link-title" title={copy.link.title} description={copy.link.description} icon={<LinkIcon />} wide>
        <LinkForm messages={messages} link={null} onLinked={onLinked} onCancel={() => setLinking(false)} />
      </FleetModal>
      <ManageDialog
        open={managing && linked}
        locale={locale}
        messages={messages}
        data={data}
        onClose={() => setManaging(false)}
        onLinked={onLinked}
        onUnlinked={() => { setManaging(false); toast.show(copy.link.unlinked); router.refresh(); }}
        onRecorded={(text) => { toast.show(text); router.refresh(); }}
      />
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
          onSaved={(number, warning, saved) => {
            setSpending(null);
            toast.show(saved && offline ? offline.copy.saved.toast : warning ? copy.errors[warning] : fill(copy.form.done, { code: entryCode(number) }));
            refresh(warning === null);
          }}
        />
      ) : null}
      <SetupDialog token={setup} messages={messages} onClose={() => setSetup(null)} onCopied={() => toast.show(copy.setup.copied)} />
      {toast.node}
    </>
  );
}

/** The link's state, a pasted bank text, and the last messages received: one dialog with three tabs. */
function ManageDialog({ open, locale, messages, data, onClose, onLinked, onUnlinked, onRecorded }: Readonly<{
  open: boolean;
  locale: Locale;
  messages: Messages;
  data: OwnAccountData;
  onClose: () => void;
  onLinked: (token: string) => void;
  onUnlinked: () => void;
  onRecorded: (text: string) => void;
}>) {
  const copy = messages.wallet;
  const format = formatters(locale);
  const [tab, setTab] = useState<ManageTab>("link");
  const tabs = (["link", "paste", "messages"] as const).map((id) => ({ id, label: copy.manage.tabs[id] }));
  return (
    <FleetModal open={open} onClose={onClose} titleId="wallet-manage-title" title={copy.manage.title} description={copy.manage.description} icon={<LinkIcon />} wide>
      <ModalTabs idPrefix="wallet-manage" label={copy.manage.title} tabs={tabs} active={tab} onSelect={setTab} />
      <ModalTabPanel idPrefix="wallet-manage" tab="link" active={tab === "link"}>
        {data.link ? <LinkState locale={locale} messages={messages} link={data.link} onLinked={onLinked} onUnlinked={onUnlinked} /> : null}
      </ModalTabPanel>
      <ModalTabPanel idPrefix="wallet-manage" tab="paste" active={tab === "paste"}>
        <PasteForm messages={messages} onRecorded={onRecorded} />
      </ModalTabPanel>
      <ModalTabPanel idPrefix="wallet-manage" tab="messages" active={tab === "messages"}>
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
      </ModalTabPanel>
      <ModalActions>
        <button type="button" className="btn secondary" onClick={onClose}><CancelIcon />{copy.manage.close}</button>
      </ModalActions>
    </FleetModal>
  );
}

/** The linked account, a new phone address, editing and unlinking. */
function LinkState({ locale, messages, link, onLinked, onUnlinked }: Readonly<{ locale: Locale; messages: Messages; link: BankLink; onLinked: (token: string) => void; onUnlinked: () => void }>) {
  const copy = messages.wallet.link;
  const format = formatters(locale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WalletError | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirm, confirmNode] = useConfirm();

  async function renewAddress() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await linkBankAccountAction({ bankName: link.bankName, accountLast4: link.accountLast4, cardLast4: link.cardLast4 ?? "" });
      if (result.ok) onLinked(result.token);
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
    setError(null);
    try {
      const result = await unlinkBankAccountAction();
      if (result.ok) onUnlinked();
      else setError("failed");
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  if (editing) return <LinkForm messages={messages} link={link} onLinked={onLinked} onCancel={() => setEditing(false)} />;
  return (
    <div className="wallet-link">
      <p className="wallet-link-bank">
        <span className="status sm tone-success">{copy.linkedTitle}</span>
        <strong>{fill(copy.linkedAs, { bank: link.bankName, account: link.accountLast4 })}</strong>
        {link.cardLast4 ? <small>{fill(copy.linkedCard, { card: link.cardLast4 })}</small> : null}
      </p>
      <p className="hint">{link.lastMessageAt ? fill(copy.lastMessage, { time: format.dateTime(link.lastMessageAt) }) : copy.noMessageYet}</p>
      {error ? <p className="notice tone-danger" role="alert">{messages.wallet.errors[error]}</p> : null}
      <div className="wallet-link-actions">
        <button type="button" className="btn secondary compact" disabled={busy} onClick={() => void renewAddress()} title={copy.newAddressHint}>{copy.newAddress}</button>
        <button type="button" className="btn secondary compact" disabled={busy} onClick={() => setEditing(true)}>{messages.wallet.history.edit}</button>
        <button type="button" className="btn danger compact" disabled={busy} onClick={() => void unlink()}>{copy.unlink}</button>
      </div>
      {confirmNode}
    </div>
  );
}

/** Bank name and the last digits: linking for the first time (`link` null) or changing the linked account. */
function LinkForm({ messages, link, onLinked, onCancel }: Readonly<{ messages: Messages; link: BankLink | null; onLinked: (token: string) => void; onCancel: () => void }>) {
  const copy = messages.wallet.link;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WalletError | null>(null);
  const [bankName, setBankName] = useState(link?.bankName ?? "");
  const [accountLast4, setAccountLast4] = useState(link?.accountLast4 ?? "");
  const [cardLast4, setCardLast4] = useState(link?.cardLast4 ?? "");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await linkBankAccountAction({ bankName, accountLast4, cardLast4 });
      if (result.ok) onLinked(result.token);
      else setError(result.error);
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  return (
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
          <button className="btn secondary" type="button" onClick={onCancel} disabled={busy}><CancelIcon />{messages.wallet.form.cancel}</button>
        </ModalActions>
      </fieldset>
    </form>
  );
}

/** Paste a bank text the phone did not forward. */
function PasteForm({ messages, onRecorded }: Readonly<{ messages: Messages; onRecorded: (text: string) => void }>) {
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
    <form className="fleet-form" onSubmit={(event) => void submit(event)} aria-busy={busy || undefined}>
      <fieldset className="fleet-fieldset wallet-paste" disabled={busy}>
        <p className="hint">{copy.description}</p>
        <textarea className="textarea" rows={4} dir="auto" required minLength={8} maxLength={SMS_MAX_LENGTH} placeholder={copy.placeholder} value={text} onChange={(event) => setText(event.currentTarget.value)} aria-label={copy.title} />
        {result ? <p className={`notice ${result.tone}`} role="status">{result.text}</p> : null}
        <button className="btn primary" type="submit" aria-busy={busy || undefined}>{busy ? copy.submitting : copy.submit}</button>
      </fieldset>
    </form>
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
