"use client";

import Link from "next/link";
import { useRouter } from "@/components/offline/router";
import { useRef } from "react";
import { BackLink } from "@/components/layout/back-link";
import { fill, formatters } from "@/components/fleet/format";
import { faultTone, PRIORITY_TONE, STAGE_TONE } from "@/components/fleet/tones";
import { useToast } from "@/components/fleet/toast";
import { cardCode, isPastDue } from "@/features/maintenance/model";
import type { VehicleDetail } from "@/features/monitor/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { SaveToggle } from "./save-toggle";
import { BackIcon, RouteIcon, WrenchIcon } from "@/components/fleet/modal-icons";
import { serviceText } from "@/components/fleet/service-panel";
import { faultTypeLabel } from "@/features/maintenance/fault-types";
import { LoadMoreButton, useFittedLoadMore } from "@/components/layout/load-more";
import { Card } from "@/components/layout/card";
import { useContentText } from "@/components/i18n/content-text";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  detail: VehicleDetail;
  showMoney: boolean;
  /** Where "back" goes; Follow-up's vehicle register by default. */
  back?: Readonly<{ href: string; label: string }>;
  /** Link to a card's page, or null where the viewer has no card page (Admin branch profile). */
  cardHref?: ((cardId: string) => string) | null;
  /** Bookmarks need `saved:use`. */
  canSave?: boolean;
  /** Save buttons on the maintenance history rows; Admin saves vehicles only (2026-12-13). Defaults to `canSave`. */
  canSaveCards?: boolean;
}>;

const STATUS_TONE = { operational: "tone-success", in_maintenance: "tone-info", needs_follow_up: "tone-warning" } as const;

const followupCardHref = (cardId: string) => `/cards/${cardId}`;

/** Vehicle record (Follow-up, and Admin from a branch): details and maintenance history, with activity then trips beside them (read-only). The supervisor is in the details (user request 2026-12-14: no separate supervisor card). */
export function VehicleDetailView({ locale, messages, detail, showMoney, back, cardHref = followupCardHref, canSave = true, canSaveCards = canSave }: Props) {
  const tx = useContentText();
  const copy = messages.monitor.vehicleDetail;
  const fleet = messages.fleet;
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const now = Date.parse(detail.generatedAt);
  const { vehicle, cards, events, trips } = detail;
  const savedCards = new Set(detail.savedCards);
  const statusLabel = vehicle.late ? messages.monitor.vehicles.late : fleet.vehicleStatuses[vehicle.status];
  const statusTone = vehicle.late ? "tone-danger" : STATUS_TONE[vehicle.status];
  // Compact history (UI review 2026-12-22): the table sits in half the page, where eight columns needed 760px and
  // scrolled sideways with clipped headers. The workshop moves under the title and the priority under the status.
  const head = copy.maintenanceColumns;
  const columns = [head.card, head.faultType, head.stage, head.due, ...(showMoney ? [head.estimate] : [])];
  const backLink = back ?? { href: "/vehicles", label: copy.back };
  const eventsPanel = useRef<HTMLElement>(null);
  const eventPage = useFittedLoadMore(events, eventsPanel);

  const vehicleColumns = messages.monitor.vehicles.columns;
  const info: [string, string][] = [
    [copy.info.plate, vehicle.plate],
    [copy.info.description, tx(vehicle.description) ?? "—"],
    [copy.info.branch, tx(vehicle.branchName)],
    [copy.info.status, statusLabel],
    [copy.info.supervisor, vehicle.supervisorName ?? messages.monitor.vehicles.unassigned],
    [copy.info.cards, format.number(vehicle.cardCount)],
    // The open card's workshop facts, as in the fleet log row (UI review 2026-12-22: missing from the record).
    ...(vehicle.openCardId ? [
      [vehicleColumns.workshop, tx(vehicle.centerName) ?? "—"],
      [vehicleColumns.faultType, vehicle.faultType ? tx(faultTypeLabel(vehicle.faultType, vehicle.faultTypeNames, locale, fleet.faultTypes)) : "—"],
      [vehicleColumns.entry, format.date(vehicle.workshopEntryAt)],
      [vehicleColumns.due, `${format.date(vehicle.dueAt)}${vehicle.late ? ` · ${messages.monitor.vehicles.late}` : ""}`],
    ] as [string, string][] : []),
    ...(detail.service ? [[messages.vehicleService.title, serviceText(detail.service, messages.vehicleService, format.number)] as [string, string]] : []),
    [copy.info.updated, `${format.dateTime(vehicle.lastActivityAt)} · ${format.ago(vehicle.lastActivityAt, now)}`],
  ];

  return (
    <>
      <section className="page-heading fleet-detail-head" aria-labelledby="monitor-vehicle-title">
        <div>
          <BackLink href={backLink.href} label={backLink.label} backLabel={messages.common.back}><BackIcon /></BackLink>
          <h1 id="monitor-vehicle-title">{vehicle.plate} <span className={`status sm ${statusTone}`}>{statusLabel}</span></h1>
          <p>{[tx(vehicle.description), tx(vehicle.branchName)].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="page-heading-actions">
          {vehicle.openCardId && vehicle.openCardNumber !== null && cardHref ? (
            <Link className="btn primary" href={cardHref(vehicle.openCardId)}><WrenchIcon />{fill(copy.openCard, { code: cardCode(vehicle.openCardNumber) })}</Link>
          ) : null}
          {canSave ? <SaveToggle kind="vehicle" id={vehicle.id} initial={vehicle.saved} messages={messages} onError={toast.show} /> : null}
          <a className="btn" href="#monitor-vehicle-trips"><RouteIcon />{copy.tripsLink}</a>
        </div>
      </section>

      <div className="fleet-detail-layout fleet-detail-layout--quad">
        <div className="fleet-detail-main">
          <Card compact title={copy.infoTitle} description={copy.infoDescription}><dl className="info-grid">
              {info.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl></Card>

          <Card className="fleet-vehicle-maintenance" compact title={copy.maintenanceTitle} description={fill(copy.maintenanceCount, { count: format.number(cards.length) })}>{cards.length === 0 ? <p className="empty-state">{copy.noCards}</p> : (
              <div className="table-scroll table-cards">
                <table className="table-fit">
                  <thead><tr>{columns.map((label) => <th key={label} scope="col">{label}</th>)}{canSaveCards ? <th scope="col"><span className="sr-only">{head.save}</span></th> : null}</tr></thead>
                  <tbody>
                    {cards.map((card) => {
                      const href = cardHref ? cardHref(card.id) : null;
                      const late = isPastDue(card, now);
                      return (
                        <tr key={card.id} className={href ? "is-clickable" : undefined} onClick={href ? () => router.push(href) : undefined}>
                          <td><span className="cell-primary">{href ? <Link href={href} onClick={(event) => event.stopPropagation()}><strong>{cardCode(card.number)}</strong></Link> : <strong>{cardCode(card.number)}</strong>}<small>{tx(card.title)}</small>{card.centerName ? <small>{head.workshop}: {tx(card.centerName)}</small> : null}</span></td>
                          <td data-label={columns[1]}><span className={`status xs no-dot ${faultTone(card.faultType)}`}>{tx(faultTypeLabel(card.faultType, card.faultTypeNames, locale, fleet.faultTypes))}</span></td>
                          <td data-label={columns[2]}><span className="badge-stack"><span className={`status sm ${STAGE_TONE[card.stage]}`}>{fleet.stages[card.stage]}</span><span className={`status sm ${PRIORITY_TONE[card.priority]}`} title={head.priority}>{fleet.priorities[card.priority]}</span></span></td>
                          <td className={late ? "cell-overdue cell-nowrap" : "cell-nowrap"} data-label={columns[3]}>{format.date(card.dueAt)}</td>
                          {showMoney ? <td className="num" data-label={columns[4]}>{format.money(card.estimatedCost)}</td> : null}
                          {canSaveCards ? <td className="cell-action"><SaveToggle kind="maintenance_card" id={card.id} initial={savedCards.has(card.id)} messages={messages} compact onError={toast.show} /></td> : null}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}</Card>
        </div>

        <aside className="fleet-detail-side">
          <Card className="fleet-vehicle-events" compact title={copy.eventsTitle} description={copy.eventsDescription} ref={eventsPanel}>{events.length === 0 ? <p className="empty-state">{copy.noEvents}</p> : (
              <div className="timeline" id="monitor-vehicle-events">
                {eventPage.visible.map((event) => (
                  <div className="event" key={event.id}>
                    <div>
                      <strong>
                        {/* Each event opens its exact card (user request 2026-12-17). */}
                        {cardHref ? <Link href={cardHref(event.cardId)}>{cardCode(event.cardNumber)}</Link> : cardCode(event.cardNumber)} · {event.kind === "stage_changed" && event.fromStage && event.toStage
                          ? fill(fleet.detail.events.stage_changed, { from: fleet.stages[event.fromStage], to: fleet.stages[event.toStage] })
                          : fleet.detail.events[event.kind as keyof typeof fleet.detail.events] ?? event.kind}
                      </strong>
                      {event.holdReason ? <small>{fleet.holdReasons[event.holdReason]}</small> : null}
                      <small>{fill(fleet.detail.eventBy, { name: event.actor, time: format.dateTime(event.createdAt) })}</small>
                    </div>
                  </div>
                ))}
              </div>
            )}{eventPage.hasMore ? (
              <LoadMoreButton messages={messages} onClick={eventPage.more} shown={format.number(eventPage.visible.length)} total={format.number(eventPage.total)} controls="monitor-vehicle-events" />
            ) : null}</Card>

          <Card compact title={copy.tripsTitle} description={copy.tripsDescription} id="monitor-vehicle-trips"><div className="fleet-panel-body">
              {trips.length === 0 ? <p className="empty-state">{copy.noTrips}</p> : (
                <ul className="fleet-task-list">
                  {trips.map((trip) => (
                    <li key={trip.id}>
                      <div>
                        <strong>{trip.number !== null ? `TR-${trip.number} · ` : ""}{tx(trip.destination) ?? "—"}</strong>
                        <small>{fill(copy.tripLine, { traveler: trip.traveler, time: `${format.dateTime(trip.startedAt)}${trip.endedAt ? ` → ${format.dateTime(trip.endedAt)}` : ""}` })}</small>
                      </div>
                      <span className={`status sm ${trip.endedAt ? "tone-success" : "tone-info"}`}>{trip.endedAt ? copy.tripDone : copy.tripActive}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div></Card>
        </aside>
      </div>

      {toast.node}
    </>
  );
}
