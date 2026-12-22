"use client";

import { useMemo, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { Card } from "@/components/layout/card";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, PlusIcon, SaveIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { fill, formatters } from "@/components/fleet/format";
import { moneyFormatter, quantityFormatter } from "@/components/wallet/format";
import { recordInventoryMovementAction, saveInventoryItemAction } from "@/features/inventory/actions";
import { INVENTORY_UNITS, ITEM_NAME_MAX, NOTE_MAX, PART_NUMBER_MAX, isLowStock, stockValue, type InventoryError, type InventoryItem, type InventoryUnit, type MovementKind } from "@/features/inventory/model";
import type { InventoryData } from "@/features/inventory/server";
import { entryCode } from "@/features/wallet/model";
import type { CardChoice } from "@/features/wallet/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

const STAT_ICONS = {
  items: "m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3ZM4 7.5l8 4.5 8-4.5M12 12v9",
  lowStock: "M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
  value: "M3 6h18v12H3zM3 10h18M7 15h3",
} as const;

export function InventoryWorkspace({ locale, messages, data, mode, title, cards, branchFilter }: Readonly<{
  locale: Locale;
  messages: Messages;
  data: InventoryData;
  mode: "manage" | "view";
  title: string;
  cards: readonly CardChoice[];
  branchFilter: string | null;
}>) {
  const copy = messages.wallet.inventory;
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const money = moneyFormatter(locale);
  const qty = quantityFormatter(locale);
  const manage = mode === "manage";
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<{ item: InventoryItem | null } | null>(null);
  const [moving, setMoving] = useState<{ item: InventoryItem; kind: MovementKind } | null>(null);
  const [navigating, startNavigation] = useTransition();

  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return term ? data.items.filter((item) => item.name.toLowerCase().includes(term) || (item.partNumber ?? "").toLowerCase().includes(term)) : data.items;
  }, [data.items, search]);
  const low = data.items.filter(isLowStock).length;

  const stats = [
    { key: "items", label: copy.stats.items, value: format.number(data.items.length), note: "", tone: "tone-brand" },
    { key: "lowStock", label: copy.stats.lowStock, value: format.number(low), note: "", tone: low > 0 ? "tone-warning" : "tone-neutral" },
    { key: "value", label: copy.stats.value, value: money(stockValue(data.items)), note: copy.stats.valueNote, tone: "tone-success" },
  ] as const;

  return (
    <>
      <DashboardHeader
        title={title}
        description={manage ? copy.description : copy.adminDescription}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={manage ? <button type="button" className="btn primary" onClick={() => setEditing({ item: null })}><PlusIcon />{copy.add}</button> : undefined}
      />

      <section className="stat-grid fleet-stat-grid span-all" aria-label={copy.stats.items}>
        {stats.map((stat) => (
          <article className={`stat-card with-icon ${stat.tone}`} key={stat.key}>
            <span className="icon-tile" aria-hidden="true"><svg viewBox="0 0 24 24"><path d={STAT_ICONS[stat.key]} /></svg></span>
            <span className="stat-label">{stat.label}</span>
            <strong className="stat-value" dir={stat.key === "value" ? "ltr" : undefined}>{stat.value}</strong>
            {stat.note ? <small className="vault-stat-note">{stat.note}</small> : null}
          </article>
        ))}
      </section>

      <section className="content-grid">
        <Card as="article" span kind="page" title={copy.items.title} description={copy.items.description} aria-busy={navigating || undefined}>
          <div className="fleet-filters">
            <label className="field compact">
              {copy.items.search}
              <input className="input" type="search" value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
            </label>
            {!manage ? (
              <label className="field compact">
                {copy.filterBranch}
                <select className="select" value={branchFilter ?? ""} onChange={(event) => { const value = event.currentTarget.value; startNavigation(() => router.push(value ? `/inventory?branch=${encodeURIComponent(value)}` : "/inventory")); }}>
                  <option value="">{copy.allBranches}</option>
                  {data.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                </select>
              </label>
            ) : null}
          </div>
          {data.items.length === 0 ? (
            <div className="empty-state centered" role="status"><strong>{manage ? copy.items.empty : copy.items.emptyAdmin}</strong></div>
          ) : shown.length === 0 ? (
            <div className="empty-state centered" role="status"><strong>{copy.items.noMatches}</strong></div>
          ) : (
            <div className="table-scroll table-cards">
              <table style={{ ["--table-min-width" as string]: manage ? "860px" : "900px" }}>
                <thead>
                  <tr>
                    <th scope="col">{copy.items.columns.name}</th>
                    {!manage ? <th scope="col">{copy.items.columns.branch}</th> : null}
                    <th scope="col" className="num">{copy.items.columns.quantity}</th>
                    <th scope="col" className="num">{copy.items.columns.unitCost}</th>
                    <th scope="col" className="num">{copy.items.columns.value}</th>
                    {manage ? <th scope="col">{copy.items.columns.actions}</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((item) => (
                    <tr key={item.id}>
                      <td className="vehicle-name">
                        <span className="cell-primary">
                          <strong>{item.name}</strong>
                          {item.partNumber ? <small dir="auto">{fill(copy.items.partNumber, { number: item.partNumber })}</small> : null}
                        </span>
                      </td>
                      {!manage ? <td data-label={copy.items.columns.branch}>{item.branchName}</td> : null}
                      <td className="num" data-label={copy.items.columns.quantity}>
                        <span className="fleet-badges">
                          <strong>{qty(item.quantity)} {copy.units[item.unit]}</strong>
                          {isLowStock(item) ? <span className="status xs tone-warning">{copy.items.low}</span> : null}
                        </span>
                        {item.minQuantity !== null ? <small className="cell-muted">{fill(copy.items.minimum, { quantity: qty(item.minQuantity) })}</small> : null}
                      </td>
                      <td className="num" data-label={copy.items.columns.unitCost} dir="ltr">{item.unitCost === null ? "—" : money(item.unitCost)}</td>
                      <td className="num" data-label={copy.items.columns.value} dir="ltr">{item.unitCost === null ? "—" : money(item.unitCost * item.quantity)}</td>
                      {manage ? (
                        <td data-label={copy.items.columns.actions}>
                          <span className="wallet-row-actions">
                            <button type="button" className="btn primary compact" onClick={() => setMoving({ item, kind: "in" })}>{copy.items.in}</button>
                            <button type="button" className="btn secondary compact" disabled={item.quantity <= 0} onClick={() => setMoving({ item, kind: "out" })}>{copy.items.out}</button>
                            <button type="button" className="btn secondary compact" onClick={() => setEditing({ item })}>{copy.items.edit}</button>
                          </span>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card as="article" span title={copy.movements.title}>
          {data.movements.length === 0 ? (
            <div className="empty-state centered" role="status"><strong>{copy.movements.empty}</strong></div>
          ) : (
            <ul className="wallet-messages">
              {data.movements.map((movement) => (
                <li key={movement.id}>
                  <span className={`status sm ${movement.kind === "in" ? "tone-success" : "tone-info"}`}>{movement.kind === "in" ? copy.movements.in : copy.movements.out}</span>
                  <strong>{movement.itemName} · {qty(movement.quantity)}</strong>
                  <small>
                    {[
                      fill(copy.movements.after, { quantity: qty(movement.quantityAfter) }),
                      movement.card ? fill(copy.movements.card, { number: movement.card.number }) : null,
                      movement.walletEntryNumber ? fill(copy.movements.entry, { code: entryCode(movement.walletEntryNumber) }) : null,
                      movement.actor,
                      format.dateTime(movement.createdAt),
                    ].filter(Boolean).join(" · ")}
                  </small>
                  {movement.note ? <p dir="auto">{movement.note}</p> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>

      {editing ? (
        <ItemDialog key={editing.item?.id ?? "new"} item={editing.item} messages={messages} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); toast.show(copy.form.saved); router.refresh(); }} />
      ) : null}
      {moving ? (
        <MovementDialog key={`${moving.item.id}-${moving.kind}`} item={moving.item} kind={moving.kind} locale={locale} messages={messages} cards={cards} onClose={() => setMoving(null)} onSaved={() => { setMoving(null); toast.show(copy.movement.done); router.refresh(); }} />
      ) : null}
      {toast.node}
    </>
  );
}

function ItemDialog({ item, messages, onClose, onSaved }: Readonly<{ item: InventoryItem | null; messages: Messages; onClose: () => void; onSaved: () => void }>) {
  const copy = messages.wallet.inventory;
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
      const result = await saveInventoryItemAction(item?.id ?? "", { name, partNumber, unit, unitCost, minQuantity });
      if (result.ok) onSaved();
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
          {error ? <p className="notice tone-danger wallet-span" role="alert">{copy.errors[error]}</p> : null}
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
  item: InventoryItem; kind: MovementKind; locale: Locale; messages: Messages; cards: readonly CardChoice[]; onClose: () => void; onSaved: () => void;
}>) {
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
      const result = await recordInventoryMovementAction({ requestId, itemId: item.id, kind, quantity, unitCost, cardId, note });
      if (result.ok) onSaved();
      else setError(result.error);
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <FleetModal open onClose={() => { if (!busy) onClose(); }} titleId="inventory-move-title" title={fill(kind === "in" ? copy.movement.inTitle : copy.movement.outTitle, { name: item.name })} description={fill(copy.movement.available, { quantity: `${qty(item.quantity)} ${copy.units[item.unit]}` })} busy={busy}>
      <form className="fleet-form" onSubmit={submit} aria-busy={busy || undefined}>
        <fieldset className="fleet-fieldset wallet-form" disabled={busy}>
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
                {cards.map((card) => <option key={card.id} value={card.id}>{`#${card.number} · ${card.plate} · ${card.title}`}</option>)}
              </select>
            </label>
          )}
          <label className="field wallet-span">
            <span className="field-label">{copy.movement.note}</span>
            <input className="input" maxLength={NOTE_MAX} value={note} onChange={(event) => setNote(event.currentTarget.value)} aria-invalid={error === "invalidNote" || undefined} />
          </label>
          {error ? <p className="notice tone-danger wallet-span" role="alert">{copy.errors[error]}</p> : null}
          <ModalActions className="wallet-span">
            <button className="btn primary" type="submit" aria-busy={busy || undefined}><SaveIcon />{busy ? copy.movement.submitting : copy.movement.submit}</button>
            <button className="btn secondary" type="button" onClick={onClose} disabled={busy}><CancelIcon />{copy.movement.cancel}</button>
          </ModalActions>
        </fieldset>
      </form>
    </FleetModal>
  );
}
