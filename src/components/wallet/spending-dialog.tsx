"use client";

import { useState, type FormEvent } from "react";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, SaveIcon } from "@/components/fleet/modal-icons";
import { fill } from "@/components/fleet/format";
import { InvoiceInput } from "@/components/wallet/invoice-input";
import { moneyFormatter } from "@/components/wallet/format";
import { INVENTORY_UNITS, type InventoryItem, type InventoryUnit } from "@/features/inventory/model";
import { DESCRIPTION_MAX, WALLET_CATEGORIES, entryCode, riyadhToday, type WalletCategory, type WalletEntry, type WalletError } from "@/features/wallet/model";
import type { CardChoice } from "@/features/wallet/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";
import { FormDraft } from "@/components/offline/form-draft";
import { useFormError, useRecord } from "@/components/offline/use-local";

const NEW_ITEM = "__new";

/**
 * Spending: cash recorded by hand (`entry` null: amount, date, purpose, invoice required), or the purpose
 * and invoice of an entry from a bank text (`entry`). Spare parts may go into the branch inventory.
 * Sent as multipart to the wallet routes, which authorize and check everything again.
 */
export function SpendingDialog({ open, entry, locale, messages, cards, items, onClose, onSaved }: Readonly<{
  open: boolean;
  entry: WalletEntry | null;
  locale: Locale;
  messages: Messages;
  cards: readonly CardChoice[];
  items: readonly InventoryItem[];
  onClose: () => void;
  onSaved: (number: number, warning: WalletError | null, /** On this device only, for now. */ saved?: boolean) => void;
}>) {
  const tx = useContentText();
  const copy = messages.wallet;
  const money = moneyFormatter(locale);
  const manual = entry === null;
  const formError = useFormError();
  const record = useRecord();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WalletError | null>(null);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(() => riyadhToday());
  const [category, setCategory] = useState<WalletCategory>(entry?.category ?? "maintenance_card");
  const [cardId, setCardId] = useState(entry?.card?.id ?? "");
  const [description, setDescription] = useState(entry?.description ?? "");
  const [invoice, setInvoice] = useState<File | null>(null);
  const [addParts, setAddParts] = useState(false);
  const [itemId, setItemId] = useState(items[0]?.id ?? NEW_ITEM);
  const [itemName, setItemName] = useState("");
  const [unit, setUnit] = useState<InventoryUnit>("piece");
  const [quantity, setQuantity] = useState("1");

  const draft = manual ? "wallet.spend" as const : `wallet.classify:${entry.id}` as const;
  const state = { amount, date, category, cardId, description, invoice, addParts, itemId, itemName, unit, quantity };
  function restore(kept: typeof state) {
    setAmount(kept.amount);
    setDate(kept.date);
    setCategory(kept.category);
    setCardId(cards.some((card) => card.id === kept.cardId) ? kept.cardId : entry?.card?.id ?? "");
    setDescription(kept.description);
    setInvoice(kept.invoice);
    setAddParts(kept.addParts);
    setItemId(items.some((item) => item.id === kept.itemId) ? kept.itemId : NEW_ITEM);
    setItemName(kept.itemName);
    setUnit(kept.unit);
    setQuantity(kept.quantity);
  }

  function reset() {
    setError(null);
    setRequestId(crypto.randomUUID());
    setAmount("");
    setDate(riyadhToday());
    setInvoice(null);
    setAddParts(false);
    setItemName("");
    setQuantity("1");
  }

  function close() {
    if (busy) return;
    reset();
    onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!invoice && !(entry?.hasInvoice)) { setError("invoiceRequired"); return; }
    setBusy(true);
    setError(null);
    const form = new FormData();
    if (manual) {
      form.set("requestId", requestId);
      form.set("amount", amount);
      form.set("occurredOn", date);
    }
    form.set("category", category);
    if (category === "maintenance_card") form.set("cardId", cardId);
    form.set("description", description);
    if (category === "spare_parts" && addParts) {
      form.set("addToInventory", "1");
      form.set("partQuantity", quantity);
      form.set("partUnit", unit);
      if (itemId === NEW_ITEM) form.set("partName", itemName);
      else form.set("partItemId", itemId);
    }
    if (record) {
      const sent = await record([{
        kind: manual ? "wallet.spend" : "wallet.classify", entityId: entry?.id ?? null, payload: Object.fromEntries(form.entries()),
        files: invoice ? [{ field: "invoice", blob: invoice, name: "invoice.jpg" }] : [],
        label: [money(manual ? Number(amount.replace(",", ".")) || 0 : entry.amount), description].filter(Boolean).join(" · ").slice(0, 80),
      }], { draft }).catch(() => null);
      setBusy(false);
      if (sent?.ok) { reset(); onSaved(typeof sent.result.number === "number" ? sent.result.number : entry?.number ?? 0, null, sent.saved); }
      // The spending was saved; only the inventory step failed.
      else if (sent?.error === "invalidItem") { reset(); onSaved(entry?.number ?? 0, "invalidItem"); }
      else setError(sent && sent.error in copy.errors ? sent.error as WalletError : "failed");
      return;
    }
    if (invoice) form.set("invoice", invoice);
    try {
      const response = await fetch(manual ? "/api/wallet/entries" : `/api/wallet/entries/${entry.id}`, { method: "POST", body: form });
      const body = await response.json().catch(() => ({})) as { number?: number; error?: WalletError };
      if (response.ok && typeof body.number === "number") {
        reset();
        onSaved(body.number, null);
      } else if (body.error === "invalidItem") {
        // The spending was saved; only the inventory step failed.
        reset();
        onSaved(entry?.number ?? 0, "invalidItem");
      } else {
        setError(body.error && body.error in copy.errors ? body.error : "failed");
      }
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  const invalid = (...codes: WalletError[]) => (error !== null && codes.includes(error)) || undefined;
  const title = manual ? copy.form.manualTitle : fill(copy.form.classifyTitle, { code: entryCode(entry.number) });

  return (
    <FleetModal open={open} onClose={close} titleId="wallet-spending-title" title={title} description={manual ? copy.form.manualHint : copy.form.classifyHint} busy={busy} wide>
      {open ? (
        <form className="fleet-form" onSubmit={submit} aria-busy={busy || undefined}>
          <fieldset className="fleet-fieldset wallet-form" disabled={busy}>
            <FormDraft name={draft} state={state} restore={restore} />
            {entry ? (
              <p className="notice wallet-span" role="status">
                <strong dir="ltr">−{money(entry.amount)}</strong>
                {" · "}{new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh" }).format(Date.parse(entry.occurredAt))}
                {entry.counterparty ? ` · ${entry.counterparty}` : ""}
              </p>
            ) : (
              <>
                <label className="field">
                  <span className="field-label">{copy.form.amount} <span className="required">*</span></span>
                  <input className="input" inputMode="decimal" dir="ltr" autoComplete="off" required value={amount} onChange={(event) => setAmount(event.currentTarget.value)} aria-invalid={invalid("invalidAmount")} />
                </label>
                <label className="field">
                  <span className="field-label">{copy.form.date} <span className="required">*</span></span>
                  <input className="input" type="date" min="2020-01-01" max={riyadhToday()} required value={date} onChange={(event) => setDate(event.currentTarget.value)} aria-invalid={invalid("invalidDate")} />
                </label>
              </>
            )}

            <div className="field wallet-span">
              <span className="field-label" id="wallet-category-label">{copy.form.category} <span className="required">*</span></span>
              <div className="notification-tabs vault-kind-tabs" role="radiogroup" aria-labelledby="wallet-category-label">
                {WALLET_CATEGORIES.map((value) => (
                  <button key={value} type="button" role="radio" aria-checked={category === value} className={`btn compact ${category === value ? "primary" : "secondary"}`} onClick={() => { setCategory(value); setError(null); }}>
                    {copy.categories[value]}
                  </button>
                ))}
              </div>
            </div>

            {category === "maintenance_card" ? (
              <label className="field wallet-span">
                <span className="field-label">{copy.form.card} <span className="required">*</span></span>
                {cards.length === 0 ? <span className="fleet-static">{copy.form.noCards}</span> : (
                  <select className="select" required value={cardId} onChange={(event) => setCardId(event.currentTarget.value)} aria-invalid={invalid("invalidCard", "cardNotFound")}>
                    <option value="" disabled>{copy.form.chooseCard}</option>
                    {cards.map((card) => <option key={card.id} value={card.id}>{`#${card.number} · ${card.plate} · ${tx(card.title)}`}</option>)}
                  </select>
                )}
                <span className="hint">{copy.form.cardHint}</span>
              </label>
            ) : null}

            <label className="field wallet-span">
              <span className="field-label">{copy.form.description} <span className="required">*</span></span>
              <textarea className="textarea" rows={2} required minLength={2} maxLength={DESCRIPTION_MAX} placeholder={copy.form.descriptionPlaceholder} value={description} onChange={(event) => setDescription(event.currentTarget.value)} aria-invalid={invalid("invalidDescription")} />
            </label>

            {category === "spare_parts" ? (
              <div className="field wallet-span">
                <label className="check-field">
                  <input type="checkbox" checked={addParts} onChange={(event) => setAddParts(event.currentTarget.checked)} />
                  <span>{copy.form.addToInventory}</span>
                </label>
                {addParts ? (
                  <div className="wallet-parts">
                    <label className="field">
                      <span className="field-label">{copy.form.item}</span>
                      <select className="select" value={itemId} onChange={(event) => setItemId(event.currentTarget.value)}>
                        {items.map((item) => <option key={item.id} value={item.id}>{item.partNumber ? `${tx(item.name)} · ${item.partNumber}` : tx(item.name)}</option>)}
                        <option value={NEW_ITEM}>{copy.form.newItem}</option>
                      </select>
                    </label>
                    {itemId === NEW_ITEM ? (
                      <>
                        <label className="field">
                          <span className="field-label">{copy.form.itemName} <span className="required">*</span></span>
                          <input className="input" required minLength={2} maxLength={120} value={itemName} onChange={(event) => setItemName(event.currentTarget.value)} />
                        </label>
                        <label className="field">
                          <span className="field-label">{copy.form.unit}</span>
                          <select className="select" value={unit} onChange={(event) => setUnit(event.currentTarget.value as InventoryUnit)}>
                            {INVENTORY_UNITS.map((value) => <option key={value} value={value}>{copy.inventory.units[value]}</option>)}
                          </select>
                        </label>
                      </>
                    ) : null}
                    <label className="field">
                      <span className="field-label">{copy.form.quantity} <span className="required">*</span></span>
                      <input className="input" inputMode="decimal" dir="ltr" required value={quantity} onChange={(event) => setQuantity(event.currentTarget.value)} aria-invalid={invalid("invalidQuantity")} />
                    </label>
                  </div>
                ) : null}
              </div>
            ) : null}

            <InvoiceInput messages={messages} value={invoice} onChange={setInvoice} existing={entry?.invoiceUrl ?? null} invalid={invalid("invoiceRequired", "invalidFile", "tooLarge")} disabled={busy} />

            {error ? <p className="notice tone-danger wallet-span" role="alert">{formError(copy.errors[error])}</p> : null}
            <ModalActions className="wallet-span">
              <button className="btn primary" type="submit" aria-busy={busy || undefined}><SaveIcon />{busy ? copy.form.submitting : copy.form.submit}</button>
              <button className="btn secondary" type="button" onClick={close} disabled={busy}><CancelIcon />{copy.form.cancel}</button>
            </ModalActions>
          </fieldset>
        </form>
      ) : null}
    </FleetModal>
  );
}
