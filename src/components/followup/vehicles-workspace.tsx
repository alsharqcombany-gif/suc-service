"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "@/components/offline/router";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill, formatters } from "@/components/fleet/format";
import { faultTone, PRIORITY_TONE, STAGE_TONE } from "@/components/fleet/tones";
import { useToast } from "@/components/fleet/toast";
import { cardCode, EMPTY_FILTERS, filterCards, isPastDue, sortCards, STAGES, type CardFilters } from "@/features/maintenance/model";
import { EMPTY_VEHICLE_FILTERS, filterVehicles, VEHICLE_STATUSES, vehicleStats, type VehicleFilters, type VehicleRow } from "@/features/monitor/model";
import type { VehiclesWorkspace as VehiclesData } from "@/features/monitor/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { SaveToggle } from "./save-toggle";
import { faultTypeLabel, faultTypeOptions } from "@/features/maintenance/fault-types";
import { Card } from "@/components/layout/card";
import { TabBar, TabPanel } from "@/components/layout/tabs";
import { LoadMoreButton, REGISTER_PAGE_SIZE, useLoadMore } from "@/components/layout/load-more";
import { useContentText } from "@/components/i18n/content-text";

type Tab = "vehicles" | "cards";

type Props = Readonly<{ locale: Locale; messages: Messages; data: VehiclesData; initialTab: Tab }>;

const STATUS_TONE: Record<VehicleRow["status"], string> = { operational: "tone-success", in_maintenance: "tone-info", needs_follow_up: "tone-warning" };

/** Follow-up "Vehicles and maintenance": every branch's fleet and cards, read-only, with bookmarks. */
export function VehiclesWorkspace({ locale, messages, data, initialTab }: Props) {
  const tx = useContentText();
  const copy = messages.monitor.vehicles;
  // Column labels: table headers on wide screens, card labels on phones (same order as the cells).
  const vehicleColumns = Object.values(copy.columns);
  const cardColumns = Object.values(copy.cardColumns);
  const fleet = messages.fleet;
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const now = Date.parse(data.generatedAt);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [filters, setFilters] = useState<VehicleFilters>(EMPTY_VEHICLE_FILTERS);
  const [cardFilters, setCardFilters] = useState<CardFilters>(EMPTY_FILTERS);
  const savedCards = useMemo(() => new Set(data.savedCards), [data.savedCards]);

  const stats = vehicleStats(data.vehicles);
  const vehicles = useMemo(() => filterVehicles(data.vehicles, filters, tx), [data.vehicles, filters, tx]);
  const cards = useMemo(() => sortCards(filterCards(data.cards, cardFilters, tx), "updated"), [data.cards, cardFilters, tx]);
  const supervisors = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of data.vehicles) if (row.supervisorId && row.supervisorName) map.set(row.supervisorId, row.supervisorName);
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], locale));
  }, [data.vehicles, locale]);
  // Batches of rows; a new search or filter starts again from the first batch.
  const vehiclePage = useLoadMore(vehicles, REGISTER_PAGE_SIZE, filters);
  const cardPage = useLoadMore(cards, REGISTER_PAGE_SIZE, cardFilters);
  const vehicleFiltering = Object.values(filters).some(Boolean);
  const cardFiltering = Object.values(cardFilters).some(Boolean);

  function selectTab(next: Tab) {
    setTab(next);
    const url = new URL(window.location.href);
    if (next === "cards") url.searchParams.set("view", "cards");
    else url.searchParams.delete("view");
    window.history.replaceState(null, "", url);
  }

  const summary = [
    { label: copy.stats.total, value: stats.total, note: copy.stats.totalNote },
    { label: copy.stats.atWorkshop, value: stats.atWorkshop, note: copy.stats.atWorkshopNote },
    { label: copy.stats.openCards, value: stats.openCards, note: copy.stats.openCardsNote },
    { label: copy.stats.needsAction, value: stats.needsAction, note: copy.stats.needsActionNote },
  ];

  return (
    <>
      <DashboardHeader title={copy.title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />
      <section className="stat-grid fleet-stat-grid" aria-label={copy.title}>
        {summary.map((item) => (
          <article className="stat-card elevated" key={item.label}>
            <span className="stat-label">{item.label}</span>
            <strong className="stat-value">{format.number(item.value)}</strong>
            <span className="stat-note">{item.note}</span>
          </article>
        ))}
      </section>

      <Card as="article" kind="page" span className="fleet-register" headClassName="fleet-register-head" title={tab === "vehicles" ? copy.tabs.vehicles : copy.tabs.cards} description={<>{fill(copy.shown, { count: format.number(tab === "vehicles" ? vehicles.length : cards.length) })}· {copy.readOnlyNote}</>} descriptionLive actions={<TabBar idPrefix="followup-register" label={copy.title} tabs={(["vehicles", "cards"] as const).map((key) => ({ key, label: copy.tabs[key] }))} active={tab} onSelect={selectTab} />}>
        <TabPanel idPrefix="followup-register" tab={tab} active>{tab === "vehicles" ? (
          <>
            <div className="fleet-filters">
              <label className="field compact">
                {copy.searchLabel}
                <input className="input" type="search" value={filters.query} placeholder={copy.searchPlaceholder} onChange={(event) => { const value = event.currentTarget.value; setFilters((current) => ({ ...current, query: value })); }} />
              </label>
              <label className="field compact">
                {copy.branch}
                <select className="select" value={filters.branchId} onChange={(event) => { const value = event.currentTarget.value; setFilters((current) => ({ ...current, branchId: value })); }}>
                  <option value="">{fleet.common.all}</option>
                  {data.branches.map((branch) => <option key={branch.id} value={branch.id}>{tx(branch.name)}</option>)}
                </select>
              </label>
              <label className="field compact">
                {copy.supervisor}
                <select className="select" value={filters.supervisorId} onChange={(event) => { const value = event.currentTarget.value; setFilters((current) => ({ ...current, supervisorId: value })); }}>
                  <option value="">{fleet.common.all}</option>
                  {supervisors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
              <label className="field compact">
                {copy.status}
                <select className="select" value={filters.status} onChange={(event) => { const value = event.currentTarget.value as VehicleFilters["status"]; setFilters((current) => ({ ...current, status: value })); }}>
                  <option value="">{fleet.common.all}</option>
                  {VEHICLE_STATUSES.map((value) => <option key={value} value={value}>{fleet.vehicleStatuses[value]}</option>)}
                  <option value="late">{copy.late}</option>
                </select>
              </label>
              <label className="field compact">
                {copy.faultType}
                <select className="select" value={filters.faultType} onChange={(event) => { const value = event.currentTarget.value as VehicleFilters["faultType"]; setFilters((current) => ({ ...current, faultType: value })); }}>
                  <option value="">{fleet.common.all}</option>
                  {faultTypeOptions(data.vehicles, locale, fleet.faultTypes, tx).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            </div>
            {data.vehicles.length === 0 ? (
              <div className="empty-state centered"><strong>{copy.emptyTitle}</strong><p>{copy.emptyDescription}</p></div>
            ) : vehicles.length === 0 ? (
              <div className="empty-state centered">
                <strong>{copy.noMatches}</strong>
                {vehicleFiltering ? <button type="button" className="btn secondary" onClick={() => setFilters(EMPTY_VEHICLE_FILTERS)}>{copy.clearFilters}</button> : null}
              </div>
            ) : (
              <div className="table-scroll table-cards">
                <table className="table-fit" style={{ ["--table-min-width" as string]: "1180px", ["--table-fit-min" as string]: "940px" }}>
                  <thead>
                    <tr>{vehicleColumns.map((label) => <th key={label} scope="col">{label}</th>)}</tr>
                  </thead>
                  <tbody id="followup-vehicle-rows">
                    {vehiclePage.visible.map((row) => {
                      const href = `/vehicles/${row.id}`;
                      return (
                        <tr key={row.id} className="is-clickable" onClick={() => router.push(href)}>
                          <td>
                            <span className="cell-primary">
                              <Link href={href} onClick={(event) => event.stopPropagation()} aria-label={fill(copy.openVehicle, { plate: row.plate })}><strong>{row.plate}</strong></Link>
                              {row.description ? <small>{tx(row.description)}</small> : null}
                            </span>
                          </td>
                          <td data-label={vehicleColumns[1]}>{tx(row.branchName)}</td>
                          <td data-label={vehicleColumns[2]}>{row.supervisorName ?? <span className="cell-muted">{copy.unassigned}</span>}</td>
                          <td data-label={vehicleColumns[3]}>
                            <span className={`status sm ${row.late ? "tone-danger" : STATUS_TONE[row.status]}`}>{row.late ? copy.late : fleet.vehicleStatuses[row.status]}</span>
                          </td>
                          <td data-label={vehicleColumns[4]}>{tx(row.centerName) ?? "—"}</td>
                          <td data-label={vehicleColumns[5]}>{row.faultType ? <span className={`status xs no-dot ${faultTone(row.faultType)}`}>{tx(faultTypeLabel(row.faultType, row.faultTypeNames, locale, fleet.faultTypes))}</span> : "—"}</td>
                          <td className="num" data-label={vehicleColumns[6]}>{format.number(row.cardCount)}</td>
                          <td data-label={vehicleColumns[7]}>{format.date(row.workshopEntryAt)}</td>
                          <td className={row.late ? "cell-overdue" : undefined} data-label={vehicleColumns[8]}>{format.date(row.dueAt)}</td>
                          <td className="cell-muted" data-label={vehicleColumns[9]}>{format.ago(row.lastActivityAt, now)}</td>
                          <td className="cell-action"><SaveToggle kind="vehicle" id={row.id} initial={row.saved} messages={messages} compact onError={toast.show} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {vehiclePage.hasMore ? <LoadMoreButton messages={messages} onClick={vehiclePage.more} shown={format.number(vehiclePage.visible.length)} total={format.number(vehiclePage.total)} controls="followup-vehicle-rows" /> : null}
          </>
        ) : (
          <>
            <div className="fleet-filters">
              <label className="field compact">
                {copy.searchLabel}
                <input className="input" type="search" value={cardFilters.query} placeholder={copy.cardSearchPlaceholder} onChange={(event) => { const value = event.currentTarget.value; setCardFilters((current) => ({ ...current, query: value })); }} />
              </label>
              <label className="field compact">
                {copy.branch}
                <select className="select" value={cardFilters.branchId} onChange={(event) => { const value = event.currentTarget.value; setCardFilters((current) => ({ ...current, branchId: value })); }}>
                  <option value="">{fleet.common.all}</option>
                  {data.branches.map((branch) => <option key={branch.id} value={branch.id}>{tx(branch.name)}</option>)}
                </select>
              </label>
              <label className="field compact">
                {copy.faultType}
                <select className="select" value={cardFilters.faultType} onChange={(event) => { const value = event.currentTarget.value; setCardFilters((current) => ({ ...current, faultType: value })); }}>
                  <option value="">{fleet.common.all}</option>
                  {faultTypeOptions(data.cards, locale, fleet.faultTypes, tx).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
              <label className="field compact">
                {copy.status}
                <select className="select" value={cardFilters.stage} onChange={(event) => { const value = event.currentTarget.value; setCardFilters((current) => ({ ...current, stage: value })); }}>
                  <option value="">{fleet.common.all}</option>
                  <option value="open">{fleet.cards.openOnly}</option>
                  {STAGES.map((value) => <option key={value} value={value}>{fleet.stages[value]}</option>)}
                </select>
              </label>
            </div>
            {data.cards.length === 0 ? (
              <div className="empty-state centered"><strong>{copy.cardsEmpty}</strong></div>
            ) : cards.length === 0 ? (
              <div className="empty-state centered">
                <strong>{copy.noMatches}</strong>
                {cardFiltering ? <button type="button" className="btn secondary" onClick={() => setCardFilters(EMPTY_FILTERS)}>{copy.clearFilters}</button> : null}
              </div>
            ) : (
              <div className="table-scroll table-cards">
                <table className="table-fit" style={{ ["--table-min-width" as string]: "900px", ["--table-fit-min" as string]: "760px" }}>
                  <thead>
                    <tr>{cardColumns.map((label) => <th key={label} scope="col">{label}</th>)}</tr>
                  </thead>
                  <tbody id="followup-card-rows">
                    {cardPage.visible.map((card) => {
                      const href = `/cards/${card.id}`;
                      const late = isPastDue(card, now);
                      return (
                        <tr key={card.id} className="is-clickable" onClick={() => router.push(href)}>
                          <td><Link href={href} onClick={(event) => event.stopPropagation()}><strong>{cardCode(card.number)}</strong></Link></td>
                          <td data-label={cardColumns[1]}><span className="cell-primary"><strong>{card.plate}</strong><small>{tx(card.branchName)}</small></span></td>
                          <td data-label={cardColumns[2]}>{tx(card.centerName) ?? "—"}</td>
                          <td data-label={cardColumns[3]}>
                            <span className={`status sm ${STAGE_TONE[card.stage]}`}>{fleet.stages[card.stage]}</span>
                            {card.stage === "on_hold" && card.holdReason ? <small className="cell-muted fleet-cell-sub">{fleet.holdReasons[card.holdReason]}</small> : null}
                          </td>
                          <td data-label={cardColumns[4]}><span className={`status sm ${PRIORITY_TONE[card.priority]}`}>{fleet.priorities[card.priority]}</span></td>
                          <td className={late ? "cell-overdue" : undefined} data-label={cardColumns[5]}>
                            {format.date(card.dueAt)}
                            {late ? <small className="fleet-cell-sub">{fleet.cards.pastDue}</small> : null}
                          </td>
                          <td className="cell-muted" data-label={cardColumns[6]}>{format.ago(card.updatedAt, now)}</td>
                          <td className="cell-action"><SaveToggle kind="maintenance_card" id={card.id} initial={savedCards.has(card.id)} messages={messages} compact onError={toast.show} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {cardPage.hasMore ? <LoadMoreButton messages={messages} onClick={cardPage.more} shown={format.number(cardPage.visible.length)} total={format.number(cardPage.total)} controls="followup-card-rows" /> : null}
          </>
        )}</TabPanel>
      </Card>
      {toast.node}
    </>
  );
}
