"use client";

import { inBothLanguages } from "@/features/translation/model";
import { useMemo, useState, type FormEvent } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { Card } from "@/components/layout/card";
import { useFocusTarget } from "@/components/layout/focus-target";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, PlusIcon, SaveIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { fill, formatters } from "@/components/fleet/format";
import { moneyFormatter, quantityFormatter } from "@/components/wallet/format";
import { recordInventoryMovementAction, saveInventoryItemAction } from "@/features/inventory/actions";
import { INVENTORY_UNITS, ITEM_NAME_MAX, NOTE_MAX, PART_NUMBER_MAX, isLowStock, isOutOfStock, stockValue, type InventoryError, type InventoryItem, type InventoryUnit, type MovementKind } from "@/features/inventory/model";
import type { InventoryData } from "@/features/inventory/server";
import type { CardChoice } from "@/features/wallet/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";
import { OnDevice } from "@/components/offline/on-device";
import { useOffline } from "@/components/offline/offline-provider";
import { FormDraft } from "@/components/offline/form-draft";
import { useFormError, useLocalItems, useRecord, useRefresh, type Sent } from "@/components/offline/use-local";

const STAT_ICONS = {
  items: "m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3ZM4 7.5l8 4.5 8-4.5M12 12v9",
  lowStock: "M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
  outOfStock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM5.6 5.6l12.8 12.8",
  value: "M3 6h18v12H3zM3 10h18M7 15h3",
} as const;

/**
 * Branch inventory, in the same flow as the bank account page (user request 2026-12-27). Before the first part: one card
 * that invites to add it. Then the summary and the register of parts.
 */
export function InventoryWorkspace({ locale, messages, data: serverData, title, cards }: Readonly<{
  locale: Locale;
  messages: Messages;
  data: InventoryData;
  title: string;
  cards: readonly CardChoice[];
}>) {
  const tx = useContentText();
  const copy = messages.wallet.inventory;
  const refresh = useRefresh();
  const offline = useOffline();
  const items = useLocalItems(serverData.items);
  const data = { items };
  const toast = useToast();
  const format = formatters(locale);
  const money = moneyFormatter(locale);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<{ item: InventoryItem | null } | null>(null);
  const [moving, setMoving] = useState<{ item: InventoryItem; kind: MovementKind } | null>(null);

  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return term ? items.filter((item) => inBothLanguages(item.name, tx).toLowerCase().includes(term) || (item.partNumber ?? "").toLowerCase().includes(term)) : items;
  }, [items, search, tx]);
  // A search result (`?item=`) shows that part, highlighted.
  const focusId = useFocusTarget("item", shown);
  const hasItems = data.items.length > 0;
  const low = data.items.filter(isLowStock).length;
  const out = data.items.filter(isOutOfStock).length;

  const stats = [
    { key: "items", label: copy.stats.items, value: format.number(data.items.length), note: copy.stats.itemsNote, tone: "tone-brand" },
    { key: "lowStock", label: copy.stats.lowStock, value: format.number(low), note: copy.stats.lowStockNote, tone: low > 0 ? "tone-warning" : "tone-neutral" },
    { key: "outOfStock", label: copy.stats.outOfStock, value: format.number(out), note: copy.stats.outOfStockNote, tone: out > 0 ? "tone-danger" : "tone-neutral" },
    { key: "value", label: copy.stats.value, value: money(stockValue(data.items)), note: copy.stats.valueNote, tone: "tone-success" },
  ] as const;

  return (
    <>
      <DashboardHeader
        title={title}
        description={hasItems ? copy.overview : copy.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={hasItems ? <button type="button" className="btn primary" onClick={() => setEditing({ item: null })}><PlusIcon />{copy.add}</button> : undefined}
      />

      {hasItems ? null : (
        <section className="content-grid">
          <Card as="article" span>
            <div className="empty-state centered wallet-connect">
              <span className="icon-tile lg" aria-hidden="true"><svg viewBox="0 0 24 24"><path d={STAT_ICONS.items} /></svg></span>
              <strong>{copy.start.title}</strong>
              <p>{copy.start.description}</p>
              <button type="button" className="btn primary" onClick={() => setEditing({ item: null })}><PlusIcon />{copy.start.action}</button>
            </div>
          </Card>
        </section>
      )}

      {hasItems ? (
        <>
          <section className="stat-grid fleet-stat-grid span-all" aria-label={copy.stats.items}>
            {stats.map((stat) => (
              <article className={`stat-card with-icon ${stat.tone}`} key={stat.key}>
                <span className="icon-tile" aria-hidden="true"><svg viewBox="0 0 24 24"><path d={STAT_ICONS[stat.key]} /></svg></span>
                <span className="stat-label">{stat.label}</span>
                <strong className="stat-value" dir={stat.key === "value" ? "ltr" : undefined}>{stat.value}</strong>
                <small className="vault-stat-note">{stat.note}</small>
              </article>
            ))}
          </section>

          <section className="content-grid">
            <Card
              as="article"
              span
              kind="page"
              headClassName="fleet-register-head"
              title={copy.items.title}
              description={copy.items.description}
              actions={(
                <div className="fleet-head-tools">
                  <label className="search-control">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
                    <span className="sr-only">{copy.items.search}</span>
                    <input type="search" value={search} placeholder={copy.items.search} onChange={(event) => setSearch(event.currentTarget.value)} autoComplete="off" />
                  </label>
                </div>
              )}
            >
              {shown.length === 0 ? (
                <div className="empty-state centered" role="status"><strong>{copy.items.noMatches}</strong></div>
              ) : (
                <ItemsTable items={shown} locale={locale} messages={messages} focusId={focusId} onMove={(item, kind) => setMoving({ item, kind })} onEdit={(item) => setEditing({ item })} />
              )}
            </Card>
          </section>
        </>
      ) : null}

      {editing ? (
        <ItemDialog key={editing.item?.id ?? "new"} item={editing.item} messages={messages} onClose={() => setEditing(null)} onSaved={(saved) => { setEditing(null); toast.show(saved && offline ? offline.copy.saved.toast : copy.form.saved); refresh(true); }} />
      ) : null}
      {moving ? (
        <MovementDialog key={`${moving.item.id}-${moving.kind}`} item={moving.item} kind={moving.kind} locale={locale} messages={messages} cards={cards} onClose={() => setMoving(null)} onSaved={(saved) => { setMoving(null); toast.show(saved && offline ? offline.copy.saved.toast : copy.movement.done); refresh(true); }} />
      ) : null}
      {toast.node}
    </>
  );
}

function settle(sent: Sent, errors: Readonly<Record<InventoryError, string>>, onSaved: (saved: boolean) => void, setError: (error: InventoryError) => void) {
  if (sent.ok) onSaved(sent.saved);
  else setError(sent.error in errors ? sent.error as InventoryError : "failed");
}

/** The parts as a table (cards on phones). */
function ItemsTable({ items, locale, messages, focusId, onMove, onEdit }: Readonly<{
  items: readonly InventoryItem[];
  locale: Locale;
  messages: Messages;
  focusId: string | null;
  onMove: (item: InventoryItem, kind: MovementKind) => void;
  onEdit: (item: InventoryItem) => void;
}>) {
  const tx = useContentText();
  const copy = messages.wallet.inventory;
  const money = moneyFormatter(locale);
  const qty = quantityFormatter(locale);
  return (
    <div className="table-scroll table-cards">
      <table style={{ ["--table-min-width" as string]: "860px" }}>
        <thead>
          <tr>
            <th scope="col">{copy.items.columns.name}</th>
            <th scope="col" className="num">{copy.items.columns.quantity}</th>
            <th scope="col" className="num">{copy.items.columns.unitCost}</th>
            <th scope="col" className="num">{copy.items.columns.value}</th>
            <th scope="col">{copy.items.columns.actions}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} data-focus={`item:${item.id}`} className={item.id === focusId ? "is-focused" : undefined}>
              <td className="vehicle-name">
                <span className="cell-primary">
                  <strong>{tx(item.name)}</strong>
                  {item.partNumber ? <small dir="auto">{fill(copy.items.partNumber, { number: item.partNumber })}</small> : null}
                  <OnDevice record={item} />
                </span>
              </td>
              <td className="num" data-label={copy.items.columns.quantity}>
                <span className="cell-primary">
                  <span className="fleet-badges">
                    <strong>{qty(item.quantity)} {copy.units[item.unit]}</strong>
                    {isOutOfStock(item) ? <span className="status xs tone-danger">{copy.items.outOfStock}</span>
                      : isLowStock(item) ? <span className="status xs tone-warning">{copy.items.low}</span> : null}
                  </span>
                  {item.minQuantity !== null ? <small>{fill(copy.items.minimum, { quantity: qty(item.minQuantity) })}</small> : null}
                </span>
              </td>
              <td className="num" data-label={copy.items.columns.unitCost} dir="ltr">{item.unitCost === null ? "—" : money(item.unitCost)}</td>
              <td className="num" data-label={copy.items.columns.value} dir="ltr">{item.unitCost === null ? "—" : money(item.unitCost * item.quantity)}</td>
              <td className="cell-wide" data-label={copy.items.columns.actions}>
                <span className="wallet-row-actions">
                  <button type="button" className="btn primary compact" onClick={() => onMove(item, "in")}>{copy.items.in}</button>
                  <button type="button" className="btn secondary compact" disabled={isOutOfStock(item)} onClick={() => onMove(item, "out")}>{copy.items.out}</button>
                  <button type="button" className="btn secondary compact" onClick={() => onEdit(item)}>{copy.items.edit}</button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ItemDialog({ item, messages, onClose, onSaved }: Readonly<{ item: InventoryItem | null; messages: Messages; onClose: () => void; onSaved: (saved: boolean) => void }>) {
  const copy = messages.wallet.inventory;
  const record = useRecord();
  const formError = useFormError();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<InventoryError | null>(null);
  const [name, setName] = useState(item?.name ?? "");
  const [partNumber, setPartNumber] = useState(item?.partNumber ?? "");
  const [unit, setUnit] = useState<InventoryUnit>(item?.unit ?? "piece");
  const [unitCost, setUnitCost] = useState(item?.unitCost === null || item?.unitCost === undefined ? "" : String(item.unitCost));
  const [minQuantity, setMinQuantity] = useState(item?.minQuantity === null || item?.minQuantity === undefined ? "" : String(item.minQuantity));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const input = { name, partNumber, unit, unitCost, minQuantity };
      if (record) return settle(await record([{ kind: "inventory.item", entityId: item?.id ?? crypto.randomUUID(), payload: { create: item === null, input }, label: name }], { draft: `inventory.item:${item?.id ?? "new"}` }), copy.errors, onSaved, setError);
      const result = await saveInventoryItemAction(item?.id ?? "", input);
      if (result.ok) onSaved(false);
      else setError(result.error);
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <FleetModal open onClose={() => { if (!busy) onClose(); }} titleId="inventory-item-title" title={item ? copy.form.editTitle : copy.form.newTitle} description={item ? undefined : copy.form.hint} busy={busy}>
      <form className="fleet-form" onSubmit={submit} aria-busy={busy || undefined}>
        <fieldset className="fleet-fieldset wallet-form" disabled={busy}>
          <FormDraft name={`inventory.item:${item?.id ?? "new"}`} state={{ name, partNumber, unit, unitCost, minQuantity }}
            restore={(draft) => { setName(draft.name); setPartNumber(draft.partNumber); setUnit(draft.unit); setUnitCost(draft.unitCost); setMinQuantity(draft.minQuantity); }} />
          <label className="field wallet-span">
            <span className="field-label">{copy.form.name} <span className="required">*</span></span>
            <input className="input" required minLength={2} maxLength={ITEM_NAME_MAX} value={name} onChange={(event) => setName(event.currentTarget.value)} aria-invalid={error === "invalidName" || error === "duplicateItem" || undefined} />
          </label>
          <label className="field">
            <span className="field-label">{copy.form.partNumber}</span>
            <input className="input" dir="auto" maxLength={PART_NUMBER_MAX} value={partNumber} onChange={(event) => setPartNumber(event.currentTarget.value)} aria-invalid={error === "invalidPartNumber" || undefined} />
          </label>
          <label className="field">
            <span className="field-label">{copy.form.unit} <span className="required">*</span></span>
            <select className="select" value={unit} onChange={(event) => setUnit(event.currentTarget.value as InventoryUnit)}>
              {INVENTORY_UNITS.map((value) => <option key={value} value={value}>{copy.units[value]}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field-label">{copy.form.unitCost}</span>
            <input className="input" inputMode="decimal" dir="ltr" value={unitCost} onChange={(event) => setUnitCost(event.currentTarget.value)} aria-invalid={error === "invalidCost" || undefined} />
          </label>
          <label className="field">
            <span className="field-label">{copy.form.minQuantity}</span>
            <input className="input" inputMode="decimal" dir="ltr" value={minQuantity} onChange={(event) => setMinQuantity(event.currentTarget.value)} aria-invalid={error === "invalidQuantity" || undefined} />
          </label>
          {error ? <p className="notice tone-danger wallet-span" role="alert">{formError(copy.errors[error])}</p> : null}
          <ModalActions className="wallet-span">
            <button className="btn primary" type="submit" aria-busy={busy || undefined}><SaveIcon />{busy ? copy.form.submitting : copy.form.submit}</button>
            <button className="btn secondary" type="button" onClick={onClose} disabled={busy}><CancelIcon />{copy.form.cancel}</button>
          </ModalActions>
        </fieldset>
      </form>
    </FleetModal>
  );
}

function MovementDialog({ item, kind, locale, messages, cards, onClose, onSaved }: Readonly<{
  item: InventoryItem; kind: MovementKind; locale: Locale; messages: Messages; cards: readonly CardChoice[]; onClose: () => void; onSaved: (saved: boolean) => void;
}>) {
  const record = useRecord();
  const formError = useFormError();
  const tx = useContentText();
  const copy = messages.wallet.inventory;
  const qty = quantityFormatter(locale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<InventoryError | null>(null);
  const [requestId] = useState(() => crypto.randomUUID());
  const [quantity, setQuantity] = useState("1");
  const [unitCost, setUnitCost] = useState(item.unitCost === null ? "" : String(item.unitCost));
  const [cardId, setCardId] = useState("");
  const [note, setNote] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (record) return settle(await record([{ kind: "inventory.move", payload: { itemId: item.id, kind, quantity, unitCost, cardId, note }, label: `${item.name} · ${quantity}` }], { draft: `inventory.move:${item.id}:${kind}` }), copy.errors, onSaved, setError);
      const result = await recordInventoryMovementAction({ requestId, itemId: item.id, kind, quantity, unitCost, cardId, note });
      if (result.ok) onSaved(false);
      else setError(result.error);
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <FleetModal open onClose={() => { if (!busy) onClose(); }} titleId="inventory-move-title" title={fill(kind === "in" ? copy.movement.inTitle : copy.movement.outTitle, { name: tx(item.name) })} description={fill(copy.movement.available, { quantity: `${qty(item.quantity)} ${copy.units[item.unit]}` })} busy={busy}>
      <form className="fleet-form" onSubmit={submit} aria-busy={busy || undefined}>
        <fieldset className="fleet-fieldset wallet-form" disabled={busy}>
          <FormDraft name={`inventory.move:${item.id}:${kind}`} state={{ quantity, unitCost, cardId, note }}
            restore={(draft) => { setQuantity(draft.quantity); setUnitCost(draft.unitCost); setCardId(cards.some((card) => card.id === draft.cardId) ? draft.cardId : ""); setNote(draft.note); }} />
          <label className="field">
            <span className="field-label">{copy.movement.quantity} <span className="required">*</span></span>
            <input className="input" inputMode="decimal" dir="ltr" required value={quantity} onChange={(event) => setQuantity(event.currentTarget.value)} aria-invalid={error === "invalidQuantity" || error === "insufficientStock" || undefined} />
          </label>
          {kind === "in" ? (
            <label className="field">
              <span className="field-label">{copy.movement.unitCost}</span>
              <input className="input" inputMode="decimal" dir="ltr" value={unitCost} onChange={(event) => setUnitCost(event.currentTarget.value)} aria-invalid={error === "invalidCost" || undefined} />
            </label>
          ) : (
            <label className="field">
              <span className="field-label">{copy.movement.card}</span>
              <select className="select" value={cardId} onChange={(event) => setCardId(event.currentTarget.value)} aria-invalid={error === "invalidCard" || error === "cardOtherBranch" || undefined}>
                <option value="">{copy.movement.noCard}</option>
                {cards.map((card) => <option key={card.id} value={card.id}>{`#${card.number} · ${card.plate} · ${tx(card.title)}`}</option>)}
              </select>
            </label>
          )}
          <label className="field wallet-span">
            <span className="field-label">{copy.movement.note}</span>
            <input className="input" maxLength={NOTE_MAX} value={note} onChange={(event) => setNote(event.currentTarget.value)} aria-invalid={error === "invalidNote" || undefined} />
          </label>
          {error ? <p className="notice tone-danger wallet-span" role="alert">{formError(copy.errors[error])}</p> : null}
          <ModalActions className="wallet-span">
            <button className="btn primary" type="submit" aria-busy={busy || undefined}><SaveIcon />{busy ? copy.movement.submitting : copy.movement.submit}</button>
            <button className="btn secondary" type="button" onClick={onClose} disabled={busy}><CancelIcon />{copy.movement.cancel}</button>
          </ModalActions>
        </fieldset>
      </form>
    </FleetModal>
  );
}
