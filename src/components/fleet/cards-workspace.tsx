"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "@/components/offline/router";
import {
  CARD_SORTS,
  cardCode,
  cardStats,
  EMPTY_FILTERS,
  filterCards,
  isPastDue,
  nextFollowUpAt,
  PRIORITIES,
  sortCards,
  STAGES,
  type CardFilters,
  type CardSort,
  type CardSummary,
} from "@/features/maintenance/model";
import type { CardsWorkspace as CardsData } from "@/features/maintenance/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { CardFormDialog } from "./card-form-dialog";
import { FaultReportsPanel } from "./fault-reports-panel";
import { ServicePanel } from "./service-panel";
import type { VehicleService } from "@/features/vehicle-service/model";
import type { FaultReport } from "@/features/faults/model";
import { fill, formatters } from "./format";
import { FleetModal } from "./modal";
import { PlusIcon, WrenchIcon } from "./modal-icons";
import { StageForm } from "./stage-form";
import { useToast } from "./toast";
import { faultTone, PRIORITY_TONE, STAGE_TONE } from "./tones";
import { faultTypeLabel, faultTypeOptions } from "@/features/maintenance/fault-types";
import { useViewOnly } from "@/components/layout/view-only";
import { Card } from "@/components/layout/card";
import { plateKey } from "@/features/vehicles/plate";
import { LoadMoreButton, REGISTER_PAGE_SIZE, useLoadMore } from "@/components/layout/load-more";
import { useContentText } from "@/components/i18n/content-text";
import { OnDevice, OnDeviceRows } from "@/components/offline/on-device";
import { useOffline } from "@/components/offline/offline-provider";
import { useLocalCards, useRefresh } from "@/components/offline/use-local";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  data: CardsData;
  /** Open fault reports from Workers (2026-12-22); null = failed to load, absent = not shown. */
  faults?: FaultReport[] | null;
  /** The report a notification opens (`?fault=`). */
  focusedFault?: FaultReport | null;
  /** Periodic service of the vehicles (2026-12-29); null: could not be loaded. */
  services?: readonly VehicleService[] | null;
}>;

export function CardsWorkspace({ locale, messages, data: serverData, faults, focusedFault = null, services }: Props) {
  const tx = useContentText();
  // Viewing another account: no "new card" (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  const copy = messages.fleet;
  const text = copy.cards;
  const router = useRouter();
  const refresh = useRefresh();
  const offline = useOffline();
  const { cards, opened } = useLocalCards(serverData.cards, serverData.centers);
  // A vehicle has one open card: one opened here counts too.
  const data = useMemo(() => ({ ...serverData, cards: [...cards], vehicles: opened.length === 0 ? serverData.vehicles : serverData.vehicles.map((item) => (opened.some((card) => plateKey(card.plate) === plateKey(item.plate)) ? { ...item, hasOpenCard: true } : item)) }), [serverData, cards, opened]);
  const toast = useToast();
  const format = formatters(locale);
  const now = Date.parse(data.generatedAt);
  const [filters, setFilters] = useState<CardFilters>(EMPTY_FILTERS);
  const [sort, setSort] = useState<CardSort>("updated");
  const [createOpen, setCreateOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [quickCard, setQuickCard] = useState<CardSummary | null>(null);

  const stats = cardStats(data.cards, now);
  const filtered = useMemo(() => sortCards(filterCards(data.cards, filters, tx), sort), [data.cards, filters, sort, tx]);
  // One list with "Load more", like every other register (it had numbered pages); filters and sort restart it.
  const view = useLoadMore(filtered, REGISTER_PAGE_SIZE, `${JSON.stringify(filters)}|${sort}`);
  const usedCenters = useMemo(() => {
    const map = new Map<string, string>();
    for (const center of data.centers) map.set(center.id, tx(center.name));
    for (const card of data.cards) if (card.centerId && card.centerName) map.set(card.centerId, tx(card.centerName));
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], locale));
  }, [data.cards, data.centers, locale, tx]);
  const usedBranches = useMemo(() => {
    const map = new Map<string, string>();
    for (const card of data.cards) map.set(card.branchId, tx(card.branchName));
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], locale));
  }, [data.cards, locale, tx]);
  const filtering = Object.values(filters).some(Boolean);

  function update<K extends keyof CardFilters>(key: K, value: CardFilters[K]) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function openCreate() {
    setFormKey((value) => value + 1);
    setCreateOpen(true);
  }

  const summary = [
    { label: text.stats.active, value: stats.active, note: fill(text.stats.pastDueNote, { count: format.number(stats.pastDue) }) },
    { label: text.stats.atWorkshop, value: stats.atWorkshop, note: "" },
    { label: text.stats.onHold, value: stats.onHold, note: "" },
    { label: text.stats.closed, value: stats.closed, note: "" },
  ];

  return (
    <>
      <DashboardHeader
        title={text.title}
        description={text.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={viewOnly ? undefined : <button type="button" className="btn primary" onClick={openCreate}><PlusIcon />{text.newCard}</button>}
      />
      <section className="stat-grid fleet-stat-grid" aria-label={text.title}>
        {summary.map((item) => (
          <article className="stat-card elevated" key={item.label}>
            <span className="stat-label">{item.label}</span>
            <strong className="stat-value">{format.number(item.value)}</strong>
            {item.note ? <span className="stat-note">{item.note}</span> : null}
          </article>
        ))}
      </section>

      {faults !== undefined ? (
        <FaultReportsPanel locale={locale} messages={messages} reports={faults} focused={focusedFault} vehicles={data.vehicles} centers={data.centers} faultTypes={data.faultTypes} />
      ) : null}

      {services !== undefined && (services === null || services.length > 0) ? (
        <ServicePanel locale={locale} messages={messages} services={services} vehicles={data.vehicles} centers={data.centers} faultTypes={data.faultTypes} />
      ) : null}

      <Card as="article" kind="page" span className="fleet-register" headClassName="fleet-register-head" title={text.registerTitle} description={fill(text.shown, { count: format.number(filtered.length) })} descriptionLive><div className="fleet-filters">
          <label className="field compact">
            {text.searchLabel}
            <input className="input" type="search" value={filters.query} placeholder={text.searchPlaceholder} onChange={(event) => update("query", event.currentTarget.value)} />
          </label>
          <label className="field compact">
            {text.branchFilter}
            <select className="select" value={filters.branchId} onChange={(event) => update("branchId", event.currentTarget.value)}>
              <option value="">{copy.common.all}</option>
              {usedBranches.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="field compact">
            {text.faultFilter}
            <select className="select" value={filters.faultType} onChange={(event) => update("faultType", event.currentTarget.value)}>
              <option value="">{copy.common.all}</option>
              {faultTypeOptions(data.cards, locale, copy.faultTypes, tx).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="field compact">
            {text.priorityFilter}
            <select className="select" value={filters.priority} onChange={(event) => update("priority", event.currentTarget.value)}>
              <option value="">{copy.common.all}</option>
              {PRIORITIES.map((value) => <option key={value} value={value}>{copy.priorities[value]}</option>)}
            </select>
          </label>
          <label className="field compact">
            {text.workshopFilter}
            <select className="select" value={filters.centerId} onChange={(event) => update("centerId", event.currentTarget.value)}>
              <option value="">{copy.common.all}</option>
              {usedCenters.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="field compact">
            {text.statusFilter}
            <select className="select" value={filters.stage} onChange={(event) => update("stage", event.currentTarget.value)}>
              <option value="">{copy.common.all}</option>
              <option value="open">{text.openOnly}</option>
              {STAGES.map((value) => <option key={value} value={value}>{copy.stages[value]}</option>)}
            </select>
          </label>
          <label className="field compact">
            {text.sortLabel}
            <select className="select" value={sort} onChange={(event) => { setSort(event.currentTarget.value as CardSort); }}>
              {CARD_SORTS.map((value) => <option key={value} value={value}>{text.sorts[value]}</option>)}
            </select>
          </label>
        </div><OnDeviceRows rows={opened.map((card) => ({ id: card.id, title: card.plate, note: card.description, time: format.dateTime(card.createdAt) }))} />{data.cards.length === 0 ? (
          <div className="empty-state centered">
            <strong>{text.emptyTitle}</strong>
            <p>{text.emptyDescription}</p>
            {viewOnly ? null : <button type="button" className="btn primary" onClick={openCreate}><PlusIcon />{text.newCard}</button>}
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty-state centered">
            <strong>{text.noMatches}</strong>
            {filtering ? <button type="button" className="btn secondary" onClick={() => { setFilters(EMPTY_FILTERS); }}>{text.clearFilters}</button> : null}
          </div>
        ) : (
          <>
            <div className="table-scroll table-cards">
              <table style={{ ["--table-min-width" as string]: "1320px" }}>
                <thead>
                  <tr>
                    {Object.values(text.columns).map((label) => <th key={label} scope="col">{label}</th>)}
                  </tr>
                </thead>
                <tbody id="fleet-card-rows">
                  {view.visible.map((card) => {
                    const followUp = nextFollowUpAt(card);
                    const late = isPastDue(card, now);
                    const followUpDue = followUp !== null && Date.parse(followUp) < now;
                    return (
                      <tr key={card.id} className="is-clickable" onClick={() => router.push(`/maintenance-cards/${card.id}`)}>
                        <td>
                          <span className="cell-primary">
                            <Link href={`/maintenance-cards/${card.id}`} onClick={(event) => event.stopPropagation()} aria-label={fill(text.openCard, { code: cardCode(card.number) })}>
                              <strong>{card.plate}</strong>
                            </Link>
                            <small>{tx(card.branchName)} · {cardCode(card.number)}</small>
                            <OnDevice record={card} />
                          </span>
                        </td>
                        <td data-label={text.columns.fault}><span className={`status xs no-dot ${faultTone(card.faultType)}`}>{tx(faultTypeLabel(card.faultType, card.faultTypeNames, locale, copy.faultTypes))}</span></td>
                        <td data-label={text.columns.workshop}>
                          <span className="cell-primary">
                            <strong>{tx(card.centerName) ?? "—"}</strong>
                            {card.centerKind ? <small>{copy.workshopKinds[card.centerKind]}</small> : null}
                          </span>
                        </td>
                        <td data-label={text.columns.status}>
                          <span className={`status sm ${STAGE_TONE[card.stage]}`}>{copy.stages[card.stage]}</span>
                          {card.stage === "on_hold" && card.holdReason ? <small className="cell-muted fleet-cell-sub">{copy.holdReasons[card.holdReason]}</small> : null}
                        </td>
                        <td data-label={text.columns.priority}><span className={`status sm ${PRIORITY_TONE[card.priority]}`}>{copy.priorities[card.priority]}</span></td>
                        <td className={late ? "cell-overdue" : undefined} data-label={text.columns.due}>
                          {format.date(card.dueAt)}
                          {late ? <small className="fleet-cell-sub">{text.pastDue}</small> : null}
                        </td>
                        <td data-label={text.columns.entry}>{format.dateTime(card.workshopEntryAt)}</td>
                        <td className={followUpDue ? "cell-overdue" : undefined} data-label={text.columns.followUp}>
                          {followUp ? format.dateTime(followUp) : "—"}
                          {followUpDue ? <small className="fleet-cell-sub">{text.followUpDue}</small> : null}
                        </td>
                        <td className="num" data-label={text.columns.cost}>{format.money(card.estimatedCost)}</td>
                        <td className="cell-muted" data-label={text.columns.updated}>{format.ago(card.updatedAt, now)}</td>
                        <td className="cell-wide">
                          {card.stage !== "closed" ? (
                            <button type="button" className="btn sm secondary" onClick={(event) => { event.stopPropagation(); setQuickCard(card); }}>{text.updateStatus}</button>
                          ) : <span className="cell-muted">—</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {view.hasMore ? <LoadMoreButton messages={messages} onClick={view.more} shown={format.number(view.visible.length)} total={format.number(view.total)} controls="fleet-card-rows" /> : null}
          </>
        )}</Card>

      <CardFormDialog
        key={formKey}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onSaved={(message, cardId) => {
          setCreateOpen(false);
          toast.show(message);
          if (cardId && !(offline && !offline.state.online)) router.push(`/maintenance-cards/${cardId}`);
        }}
        copy={copy}
          messages={messages}
        vehicles={data.vehicles}
        centers={data.centers}
        locale={locale}
          faultTypes={data.faultTypes}
      />

      <FleetModal
        open={quickCard !== null}
        onClose={() => setQuickCard(null)}
        titleId="fleet-quick-status-title"
        title={quickCard ? fill(copy.stageForm.titleFor, { code: cardCode(quickCard.number) }) : copy.stageForm.title}
        description={copy.stageForm.description}
        icon={<WrenchIcon />}
      >
        {quickCard ? (
          <>
            <div className="fleet-quick-vehicle">
              <strong>{quickCard.plate}</strong>
              <small>{tx(quickCard.branchName)} · {tx(quickCard.centerName) ?? "—"}</small>
            </div>
            <dl className="fleet-quick-meta">
              <div><dt>{copy.stageForm.faultType}</dt><dd>{tx(faultTypeLabel(quickCard.faultType, quickCard.faultTypeNames, locale, copy.faultTypes))}</dd></div>
              <div><dt>{copy.stageForm.current}</dt><dd><span className={`status sm ${STAGE_TONE[quickCard.stage]}`}>{copy.stages[quickCard.stage]}</span></dd></div>
            </dl>
            <StageForm
              key={quickCard.id + quickCard.updatedAt}
              card={quickCard}
              copy={copy}
              onCancel={() => setQuickCard(null)}
              onDone={(message) => {
                setQuickCard(null);
                toast.show(message);
                refresh(true);
              }}
            />
          </>
        ) : null}
      </FleetModal>
      {toast.node}
    </>
  );
}
