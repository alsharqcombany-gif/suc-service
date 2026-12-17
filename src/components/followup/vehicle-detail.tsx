"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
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
import { faultTypeLabel } from "@/features/maintenance/fault-types";
import { LoadMoreButton, useFittedLoadMore } from "@/components/layout/load-more";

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
  const columns = Object.entries(copy.maintenanceColumns).filter(([key]) => showMoney || key !== "estimate").map(([, label]) => label);
  const backLink = back ?? { href: "/vehicles", label: copy.back };
  const eventsPanel = useRef<HTMLElement>(null);
  const eventPage = useFittedLoadMore(events, eventsPanel);

  const info: [string, string][] = [
    [copy.info.plate, vehicle.plate],
    [copy.info.description, vehicle.description ?? "—"],
    [copy.info.branch, vehicle.branchName],
    [copy.info.status, statusLabel],
    [copy.info.supervisor, vehicle.supervisorName ?? messages.monitor.vehicles.unassigned],
    [copy.info.cards, format.number(vehicle.cardCount)],
    [copy.info.updated, `${format.dateTime(vehicle.lastActivityAt)} · ${format.ago(vehicle.lastActivityAt, now)}`],
  ];

  return (
    <>
      <section className="page-heading fleet-detail-head" aria-labelledby="monitor-vehicle-title">
        <div>
          <BackLink href={backLink.href} label={backLink.label} backLabel={messages.common.back}><BackIcon /></BackLink>
          <h1 id="monitor-vehicle-title">{vehicle.plate} <span className={`status sm ${statusTone}`}>{statusLabel}</span></h1>
          <p>{[vehicle.description, vehicle.branchName].filter(Boolean).join(" · ")}</p>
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
          <section className="panel">
            <header className="panel-head compact"><div className="panel-title"><h2>{copy.infoTitle}</h2><p>{copy.infoDescription}</p></div></header>
            <dl className="info-grid">
              {info.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
          </section>

          <section className="panel fleet-vehicle-maintenance">
            <header className="panel-head compact">
              <div className="panel-title"><h2>{copy.maintenanceTitle}</h2><p>{fill(copy.maintenanceCount, { count: format.number(cards.length) })}</p></div>
            </header>
            {cards.length === 0 ? <p className="empty-state">{copy.noCards}</p> : (
              <div className="table-scroll table-cards">
                <table style={{ ["--table-min-width" as string]: "760px" }}>
                  <thead><tr>{columns.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
                  <tbody>
                    {cards.map((card) => {
                      const href = cardHref ? cardHref(card.id) : null;
                      const late = isPastDue(card, now);
                      return (
                        <tr key={card.id} className={href ? "is-clickable" : undefined} onClick={href ? () => router.push(href) : undefined}>
                          <td><span className="cell-primary">{href ? <Link href={href} onClick={(event) => event.stopPropagation()}><strong>{cardCode(card.number)}</strong></Link> : <strong>{cardCode(card.number)}</strong>}<small>{card.title}</small></span></td>
                          <td data-label={columns[1]}><span className={`status xs no-dot ${faultTone(card.faultType)}`}>{faultTypeLabel(card.faultType, card.faultTypeNames, locale, fleet.faultTypes)}</span></td>
                          <td data-label={columns[2]}><span className={`status sm ${PRIORITY_TONE[card.priority]}`}>{fleet.priorities[card.priority]}</span></td>
                          <td data-label={columns[3]}><span className={`status sm ${STAGE_TONE[card.stage]}`}>{fleet.stages[card.stage]}</span></td>
                          <td data-label={columns[4]}>{card.centerName ?? "—"}</td>
                          <td className={late ? "cell-overdue" : undefined} data-label={columns[5]}>{format.date(card.dueAt)}</td>
                          {showMoney ? <td className="num" data-label={columns[6]}>{format.money(card.estimatedCost)}</td> : null}
                          {canSaveCards ? <td className="cell-action"><SaveToggle kind="maintenance_card" id={card.id} initial={savedCards.has(card.id)} messages={messages} compact onError={toast.show} /></td> : null}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>

        <aside className="fleet-detail-side">
          <section className="panel fleet-vehicle-events" ref={eventsPanel}>
            <header className="panel-head compact"><div className="panel-title"><h2>{copy.eventsTitle}</h2><p>{copy.eventsDescription}</p></div></header>
            {events.length === 0 ? <p className="empty-state">{copy.noEvents}</p> : (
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
            )}
            {eventPage.hasMore ? (
              <LoadMoreButton messages={messages} onClick={eventPage.more} shown={format.number(eventPage.visible.length)} total={format.number(eventPage.total)} controls="monitor-vehicle-events" />
            ) : null}
          </section>

          <section className="panel" id="monitor-vehicle-trips">
            <header className="panel-head compact"><div className="panel-title"><h2>{copy.tripsTitle}</h2><p>{copy.tripsDescription}</p></div></header>
            <div className="fleet-panel-body">
              {trips.length === 0 ? <p className="empty-state">{copy.noTrips}</p> : (
                <ul className="fleet-task-list">
                  {trips.map((trip) => (
                    <li key={trip.id}>
                      <div>
                        <strong>{trip.number !== null ? `TR-${trip.number} · ` : ""}{trip.destination ?? "—"}</strong>
                        <small>{fill(copy.tripLine, { traveler: trip.traveler, time: `${format.dateTime(trip.startedAt)}${trip.endedAt ? ` → ${format.dateTime(trip.endedAt)}` : ""}` })}</small>
                      </div>
                      <span className={`status sm ${trip.endedAt ? "tone-success" : "tone-info"}`}>{trip.endedAt ? copy.tripDone : copy.tripActive}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </aside>
      </div>

      {toast.node}
    </>
  );
}
