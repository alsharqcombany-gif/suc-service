"use client";

import { useMemo, useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, PlusIcon, SaveIcon, WarningIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { fill, formatters } from "@/components/fleet/format";
import { recordVaultTransaction, reverseVaultTransaction } from "@/features/vault/actions";
import {
  PURPOSE_MAX,
  RECORDABLE_KINDS,
  REFERENCE_MAX,
  SOURCE_MAX,
  VAULT_KINDS,
  canReverse,
  parseAmount,
  signedAmount,
  transactionCode,
  type RecipientType,
  type RecordableKind,
  type VaultError,
  type VaultKind,
  type VaultTransaction,
} from "@/features/vault/model";
import type { VaultPageData } from "@/features/vault/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { SystemRoleKey } from "@/lib/roles";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  data: VaultPageData;
  filters: Readonly<{ kind: VaultKind | null; month: string | null }>;
  /** Today in Riyadh (YYYY-MM-DD): default and latest transaction date. */
  today: string;
}>;

const KIND_TONE: Record<VaultKind, string> = { deposit: "tone-success", expense: "tone-danger", allocation: "tone-warning", reversal: "tone-info" };
const STAT_ICONS = {
  balance: "M3 6h18v12H3zM3 10h18M7 15h3",
  deposits: "M12 19V5M5 12l7-7 7 7",
  expenses: "M12 5v14M5 12l7 7 7-7",
  allocations: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 12 0v1M16 11h6M19 8v6",
} as const;

function useMoney(locale: Locale) {
  return useMemo(() => {
    const money = new Intl.NumberFormat(locale, { style: "currency", currency: "SAR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (value: number) => money.format(value);
  }, [locale]);
}

function newRequestId(): string {
  return crypto.randomUUID();
}

export function VaultWorkspace({ locale, messages, data, filters, today }: Props) {
  const copy = messages.vault;
  const router = useRouter();
  const format = formatters(locale);
  const money = useMoney(locale);
  const n = (value: number) => format.number(value);
  const toast = useToast();
  const [recordOpen, setRecordOpen] = useState(false);
  const [reversing, setReversing] = useState<VaultTransaction | null>(null);
  const [navigating, startNavigation] = useTransition();
  const { summary, allocations, history } = data;
  const filtering = filters.kind !== null || filters.month !== null;

  function applyFilters(next: Readonly<{ kind: VaultKind | null; month: string | null }>) {
    const params = new URLSearchParams();
    if (next.kind) params.set("kind", next.kind);
    if (next.month) params.set("month", next.month);
    const query = params.toString();
    startNavigation(() => router.push(query ? `/vault?${query}` : "/vault"));
  }

  const stats = [
    { key: "balance", label: copy.stats.balance, value: money(summary.balance), note: copy.stats.balanceNote, tone: summary.balance > 0 ? "tone-brand" : "tone-warning" },
    { key: "deposits", label: copy.stats.deposits, value: money(summary.deposits), note: copy.stats.netNote, tone: "tone-success" },
    { key: "expenses", label: copy.stats.expenses, value: money(summary.expenses), note: copy.stats.netNote, tone: "tone-danger" },
    { key: "allocations", label: copy.stats.allocations, value: money(summary.allocations), note: copy.stats.netNote, tone: "tone-warning" },
  ] as const;

  return (
    <>
      <DashboardHeader
        title={messages.navigation.adminPages.vault}
        description={copy.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={<button type="button" className="btn primary" onClick={() => setRecordOpen(true)}><PlusIcon />{copy.record}</button>}
      />

      <section className="stat-grid fleet-stat-grid span-all" aria-label={copy.stats.balance}>
        {stats.map((stat) => (
          <article className={`stat-card with-icon ${stat.tone}`} key={stat.key}>
            <span className="icon-tile" aria-hidden="true"><svg viewBox="0 0 24 24"><path d={STAT_ICONS[stat.key]} /></svg></span>
            <span className="stat-label">{stat.label}</span>
            <strong className="stat-value" dir="ltr">{stat.value}</strong>
            <small className="vault-stat-note">{stat.note}</small>
          </article>
        ))}
      </section>
      <p className="vault-summary-line span-all" aria-live="polite">
        {summary.lastRecordedAt ? fill(copy.stats.lastRecorded, { time: format.dateTime(summary.lastRecordedAt) }) : copy.stats.noneYet}
        {" · "}
        {fill(copy.stats.counts, { transactions: n(summary.transactions), reversals: n(summary.reversals) })}
      </p>

      <section className="content-grid">
        <article className="panel span-all" id="vault-allocations">
          <header className="panel-head">
            <div className="panel-title">
              <h2>{copy.allocations.title}</h2>
              <p>{copy.allocations.description}</p>
            </div>
          </header>
          {allocations.length === 0 ? (
            <div className="empty-state centered" role="status"><strong>{copy.allocations.empty}</strong></div>
          ) : (
            <div className="table-scroll table-cards">
              <table style={{ ["--table-min-width" as string]: "720px" }}>
                <thead>
                  <tr>
                    <th scope="col">{copy.allocations.recipient}</th>
                    <th scope="col">{copy.allocations.type}</th>
                    <th scope="col" className="num">{copy.allocations.amount}</th>
                    <th scope="col" className="num">{copy.allocations.count}</th>
                    <th scope="col">{copy.allocations.last}</th>
                  </tr>
                </thead>
                <tbody>
                  {allocations.map((row) => (
                    <tr key={`${row.type}:${row.id}`}>
                      <td className="vehicle-name"><strong>{row.name}</strong></td>
                      <td data-label={copy.allocations.type}><span className="status sm no-dot">{copy.recipientTypes[row.type]}</span></td>
                      <td className="num" data-label={copy.allocations.amount} dir="ltr">{money(row.amount)}</td>
                      <td className="num" data-label={copy.allocations.count}>{n(row.allocations)}</td>
                      <td data-label={copy.allocations.last}>{format.date(`${row.lastOccurredOn}T12:00:00+03:00`)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </article>

        <article className="panel span-all" id="vault-history" aria-busy={navigating || undefined}>
          <header className="panel-head">
            <div className="panel-title">
              <h2>{copy.history.title}</h2>
              <p>{copy.history.description}</p>
            </div>
          </header>
          <div className="fleet-filters">
            <label className="field compact">
              {copy.history.filterKind}
              <select className="select" value={filters.kind ?? ""} onChange={(event) => applyFilters({ ...filters, kind: (event.currentTarget.value || null) as VaultKind | null })}>
                <option value="">{copy.history.all}</option>
                {VAULT_KINDS.map((kind) => <option key={kind} value={kind}>{copy.kinds[kind]}</option>)}
              </select>
            </label>
            <label className="field compact">
              {copy.history.filterMonth}
              <input className="input" type="month" min="2000-01" max={today.slice(0, 7)} value={filters.month ?? ""} onChange={(event) => applyFilters({ ...filters, month: event.currentTarget.value || null })} />
            </label>
            <span className="fleet-result-count" aria-live="polite">{fill(copy.history.shown, { count: n(history.length) })}</span>
          </div>
          {data.truncated ? <p className="notice vault-truncated" role="status">{fill(copy.history.truncated, { count: n(history.length) })}</p> : null}
          {history.length === 0 ? (
            <div className="empty-state centered" role="status">
              <strong>{filtering ? copy.history.noMatches : copy.history.empty}</strong>
              {filtering ? <Link className="btn secondary" href="/vault">{copy.history.clearFilters}</Link> : null}
            </div>
          ) : (
            <div className="table-scroll table-cards">
              <table className="vault-history-table" style={{ ["--table-min-width" as string]: "1280px" }}>
                <thead>
                  <tr>
                    <th scope="col">{copy.history.columns.number}</th>
                    <th scope="col">{copy.history.columns.date}</th>
                    <th scope="col">{copy.history.columns.kind}</th>
                    <th scope="col" className="num">{copy.history.columns.amount}</th>
                    <th scope="col">{copy.history.columns.source}</th>
                    <th scope="col">{copy.history.columns.purpose}</th>
                    <th scope="col">{copy.history.columns.link}</th>
                    <th scope="col">{copy.history.columns.recordedBy}</th>
                    <th scope="col" className="num">{copy.history.columns.balance}</th>
                    <th scope="col">{copy.history.columns.actions}</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((row) => {
                    const signed = signedAmount(row);
                    const reversed = row.reversedByNumber !== null;
                    return (
                      <tr key={row.id} className={reversed ? "vault-row-reversed" : undefined}>
                        <td className="vehicle-name">
                          <span className="cell-primary">
                            <strong>{transactionCode(row.number)}</strong>
                            {row.reference ? <small>{fill(copy.history.reference, { reference: row.reference })}</small> : null}
                          </span>
                        </td>
                        <td data-label={copy.history.columns.date}>{format.date(`${row.occurredOn}T12:00:00+03:00`)}</td>
                        <td data-label={copy.history.columns.kind}>
                          <span className="fleet-badges">
                            <span className={`status sm ${KIND_TONE[row.kind]}`}>{copy.kinds[row.kind]}</span>
                            {row.kind === "reversal" && row.reversesNumber !== null ? <small>{fill(copy.history.reverses, { code: transactionCode(row.reversesNumber) })}</small> : null}
                            {reversed ? <span className="status xs no-dot tone-info">{fill(copy.history.reversedBy, { code: transactionCode(row.reversedByNumber ?? 0) })}</span> : null}
                          </span>
                        </td>
                        <td className={`num vault-amount ${signed >= 0 ? "is-in" : "is-out"}`} data-label={copy.history.columns.amount} dir="ltr">
                          {signed >= 0 ? "+" : "−"}{money(Math.abs(signed))}
                        </td>
                        <td data-label={copy.history.columns.source}>{row.source}</td>
                        <td data-label={copy.history.columns.purpose} className="vault-purpose">{row.purpose}</td>
                        <td data-label={copy.history.columns.link}>
                          {row.recipient ? (
                            <span className="cell-primary"><strong>{row.recipient.name}</strong><small>{copy.recipientTypes[row.recipient.type]}</small></span>
                          ) : row.card ? fill(copy.history.card, { number: String(row.card.number) }) : <span className="cell-muted">—</span>}
                        </td>
                        <td data-label={copy.history.columns.recordedBy}>
                          <span className="cell-primary"><strong>{row.recordedBy}</strong><small>{fill(copy.history.recordedAt, { time: format.dateTime(row.createdAt) })}</small></span>
                        </td>
                        <td className="num" data-label={copy.history.columns.balance} dir="ltr">{money(row.balanceAfter)}</td>
                        <td data-label={copy.history.columns.actions}>
                          {canReverse(row) ? (
                            <button type="button" className="btn secondary compact" onClick={() => setReversing(row)}>{copy.history.reverse}</button>
                          ) : <span className="cell-muted">—</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </article>
      </section>

      <RecordDialog
        open={recordOpen}
        locale={locale}
        messages={messages}
        data={data}
        today={today}
        onClose={() => setRecordOpen(false)}
        onRecorded={(number) => {
          setRecordOpen(false);
          toast.show(fill(copy.form.done, { code: transactionCode(number) }));
          router.refresh();
        }}
      />
      <ReverseDialog
        transaction={reversing}
        locale={locale}
        messages={messages}
        onClose={() => setReversing(null)}
        onReversed={(number) => {
          setReversing(null);
          toast.show(fill(copy.reverse.done, { code: transactionCode(number) }));
          router.refresh();
        }}
      />
      {toast.node}
    </>
  );
}

function VaultIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="12" cy="12" r="3.5" /><path d="M12 8.5V7M12 17v-1.5M15.5 12H17M7 12h1.5" /></svg>;
}

/** Record a deposit, an expense (optionally for a maintenance card), or an allocation to an employee or a branch. */
function RecordDialog({ open, locale, messages, data, today, onClose, onRecorded }: Readonly<{
  open: boolean;
  locale: Locale;
  messages: Messages;
  data: VaultPageData;
  today: string;
  onClose: () => void;
  onRecorded: (number: number) => void;
}>) {
  const copy = messages.vault;
  const money = useMoney(locale);
  const roleLabels = messages.navigation.roles as Record<SystemRoleKey, string>;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<VaultError | null>(null);
  const [requestId, setRequestId] = useState(newRequestId);
  const [kind, setKind] = useState<RecordableKind>("deposit");
  const [amount, setAmount] = useState("");
  const [occurredOn, setOccurredOn] = useState(today);
  const [source, setSource] = useState("");
  const [purpose, setPurpose] = useState("");
  const [reference, setReference] = useState("");
  const [recipientType, setRecipientType] = useState<RecipientType>("user");
  const [recipientId, setRecipientId] = useState("");
  const [cardNumber, setCardNumber] = useState("");

  const parsedAmount = parseAmount(amount);
  const projected = parsedAmount === null ? null : data.summary.balance + (kind === "deposit" ? 1 : -1) * Number(parsedAmount);
  const recipients = recipientType === "user" ? data.people : data.branches;

  function reset() {
    setError(null);
    setRequestId(newRequestId());
    setKind("deposit");
    setAmount("");
    setOccurredOn(today);
    setSource("");
    setPurpose("");
    setReference("");
    setRecipientType("user");
    setRecipientId("");
    setCardNumber("");
  }

  function close() {
    if (busy) return;
    reset();
    onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await recordVaultTransaction({
        requestId, kind, amount, occurredOn, source, purpose, reference,
        recipientType: kind === "allocation" ? recipientType : "",
        recipientId: kind === "allocation" ? recipientId : "",
        cardNumber: kind === "expense" ? cardNumber : "",
      });
      if (result.ok) {
        reset();
        onRecorded(result.number);
      } else {
        setError(result.error);
      }
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  const invalid = (...codes: VaultError[]) => (error !== null && codes.includes(error)) || undefined;

  return (
    <FleetModal open={open} onClose={close} titleId="vault-record-title" title={copy.form.title} description={copy.form.hint} busy={busy} icon={<VaultIcon />} wide>
      {open ? (
        <form className="fleet-form" onSubmit={submit} aria-busy={busy || undefined}>
          <fieldset className="fleet-fieldset vault-form" disabled={busy}>
            <div className="field vault-span">
              <span className="field-label" id="vault-kind-label">{copy.form.kind} <span className="required">*</span></span>
              <div className="notification-tabs vault-kind-tabs" role="radiogroup" aria-labelledby="vault-kind-label">
                {RECORDABLE_KINDS.map((value) => (
                  <button key={value} type="button" role="radio" aria-checked={kind === value} className={`btn compact ${kind === value ? "primary" : "secondary"}`} onClick={() => { setKind(value); setError(null); }}>
                    {copy.kinds[value]}
                  </button>
                ))}
              </div>
              <span className="hint">{copy.form.kindHints[kind]}</span>
            </div>

            <label className="field">
              <span className="field-label">{copy.form.amount} <span className="required">*</span></span>
              <input className="input" name="amount" inputMode="decimal" autoComplete="off" dir="ltr" placeholder={copy.form.amountPlaceholder} required value={amount} onChange={(event) => setAmount(event.currentTarget.value)} aria-invalid={invalid("invalidAmount", "insufficientBalance")} />
              {projected !== null ? <span className={`hint${projected < 0 ? " vault-hint-danger" : ""}`}>{fill(copy.form.balanceAfter, { amount: money(projected) })}</span> : null}
            </label>
            <label className="field">
              <span className="field-label">{copy.form.date} <span className="required">*</span></span>
              <input className="input" type="date" name="occurredOn" min="2000-01-01" max={today} required value={occurredOn} onChange={(event) => setOccurredOn(event.currentTarget.value)} aria-invalid={invalid("invalidDate", "futureDate")} />
            </label>

            {kind === "allocation" ? (
              <>
                <label className="field">
                  <span className="field-label">{copy.form.recipientType} <span className="required">*</span></span>
                  <select className="select" value={recipientType} onChange={(event) => { setRecipientType(event.currentTarget.value as RecipientType); setRecipientId(""); }}>
                    <option value="user">{copy.recipientTypes.user}</option>
                    <option value="branch">{copy.recipientTypes.branch}</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">{copy.form.recipient} <span className="required">*</span></span>
                  {recipients.length === 0 ? <span className="fleet-static">{copy.form.noRecipients}</span> : (
                    <select className="select" required value={recipientId} onChange={(event) => setRecipientId(event.currentTarget.value)} aria-invalid={invalid("invalidRecipient", "recipientNotFound")}>
                      <option value="" disabled>{recipientType === "user" ? copy.form.chooseEmployee : copy.form.chooseBranch}</option>
                      {recipients.map((option) => (
                        <option key={option.id} value={option.id}>{option.detail && option.detail in roleLabels ? `${option.name} · ${roleLabels[option.detail as SystemRoleKey]}` : option.name}</option>
                      ))}
                    </select>
                  )}
                </label>
              </>
            ) : null}

            <label className="field">
              <span className="field-label">{copy.form.source} <span className="required">*</span></span>
              <input className="input" name="source" required minLength={2} maxLength={SOURCE_MAX} placeholder={copy.form.sourcePlaceholders[kind]} value={source} onChange={(event) => setSource(event.currentTarget.value)} aria-invalid={invalid("invalidSource")} />
              <span className="hint">{copy.form.sourceHints[kind]}</span>
            </label>
            <label className="field">
              <span className="field-label">{copy.form.reference}</span>
              <input className="input" name="reference" maxLength={REFERENCE_MAX} placeholder={copy.form.referencePlaceholder} value={reference} onChange={(event) => setReference(event.currentTarget.value)} aria-invalid={invalid("invalidReference")} />
            </label>

            {kind === "expense" ? (
              <label className="field vault-span">
                <span className="field-label">{copy.form.card}</span>
                <input className="input" name="cardNumber" dir="ltr" autoComplete="off" placeholder={copy.form.cardPlaceholder} value={cardNumber} onChange={(event) => setCardNumber(event.currentTarget.value)} aria-invalid={invalid("invalidCard", "cardNotFound")} />
                <span className="hint">{copy.form.cardHint}</span>
              </label>
            ) : null}

            <label className="field vault-span">
              <span className="field-label">{copy.form.purpose} <span className="required">*</span></span>
              <textarea className="textarea" name="purpose" rows={3} required minLength={2} maxLength={PURPOSE_MAX} placeholder={copy.form.purposePlaceholder} value={purpose} onChange={(event) => setPurpose(event.currentTarget.value)} aria-invalid={invalid("invalidPurpose")} />
            </label>

            {error ? <p className="notice tone-danger vault-span" role="alert">{copy.errors[error]}</p> : null}
            <ModalActions className="vault-span">
              <button className="btn primary" type="submit" aria-busy={busy || undefined}><SaveIcon />{busy ? copy.form.submitting : copy.form.submit}</button>
              <button className="btn secondary" type="button" onClick={close} disabled={busy}><CancelIcon />{copy.form.cancel}</button>
            </ModalActions>
          </fieldset>
        </form>
      ) : null}
    </FleetModal>
  );
}

/** Reverse one transaction with a reason; the original stays in the history. */
function ReverseDialog({ transaction, locale, messages, onClose, onReversed }: Readonly<{
  transaction: VaultTransaction | null;
  locale: Locale;
  messages: Messages;
  onClose: () => void;
  onReversed: (number: number) => void;
}>) {
  const copy = messages.vault;
  const money = useMoney(locale);
  const format = formatters(locale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<VaultError | null>(null);
  const [reason, setReason] = useState("");
  const [requestId, setRequestId] = useState(newRequestId);

  function reset() {
    setError(null);
    setReason("");
    setRequestId(newRequestId());
  }

  function close() {
    if (busy) return;
    reset();
    onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !transaction) return;
    setBusy(true);
    setError(null);
    try {
      const result = await reverseVaultTransaction({ requestId, transactionId: transaction.id, reason });
      if (result.ok) {
        reset();
        onReversed(result.number);
      } else {
        setError(result.error);
      }
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  const code = transaction ? transactionCode(transaction.number) : "";
  return (
    <FleetModal open={transaction !== null} onClose={close} titleId="vault-reverse-title" title={fill(copy.reverse.title, { code })} description={copy.reverse.hint} busy={busy} icon={<WarningIcon />} tone="danger">
      {transaction ? (
        <form className="fleet-form" onSubmit={submit} aria-busy={busy || undefined}>
          <fieldset className="fleet-fieldset" disabled={busy}>
            <p className="notice" role="status">
              {fill(copy.reverse.summary, { kind: copy.kinds[transaction.kind], amount: money(transaction.amount), date: format.date(`${transaction.occurredOn}T12:00:00+03:00`) })}
              {" — "}{transaction.purpose}
            </p>
            {transaction.kind === "expense" && transaction.card ? <p className="hint">{fill(copy.reverse.cardNote, { number: String(transaction.card.number) })}</p> : null}
            <label className="field">
              <span className="field-label">{copy.reverse.reason} <span className="required">*</span></span>
              <textarea className="textarea" name="reason" rows={3} required minLength={2} maxLength={PURPOSE_MAX} placeholder={copy.reverse.reasonPlaceholder} value={reason} onChange={(event) => setReason(event.currentTarget.value)} aria-invalid={error === "invalidPurpose" || undefined} />
            </label>
            {error ? <p className="notice tone-danger" role="alert">{copy.errors[error]}</p> : null}
            <ModalActions>
              <button className="btn danger" type="submit" aria-busy={busy || undefined}><WarningIcon />{busy ? copy.reverse.submitting : copy.reverse.submit}</button>
              <button className="btn secondary" type="button" onClick={close} disabled={busy}><CancelIcon />{copy.reverse.cancel}</button>
            </ModalActions>
          </fieldset>
        </form>
      ) : null}
    </FleetModal>
  );
}
