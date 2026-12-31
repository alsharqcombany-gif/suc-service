"use client";

import Link from "next/link";
import { useRouter } from "@/components/offline/router";
import { useMemo, useState } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { Card } from "@/components/layout/card";
import { LoadMoreButton, REGISTER_PAGE_SIZE, useLoadMore } from "@/components/layout/load-more";
import { DRIVER_STATUS_TONE, filterDrivers, type DriverStatus, type DriverSummary } from "@/features/drivers/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

const STATUSES: readonly DriverStatus[] = ["onTrip", "available", "suspended"];

/** Applications Department › Drivers (2026-12-22): every Driver of every branch; each row opens that Driver's profile. */
export function DriversDirectory({ locale, messages, drivers }: Readonly<{ locale: Locale; messages: Messages; drivers: readonly DriverSummary[] }>) {
  const tx = useContentText();
  const copy = messages.applications.drivers;
  const format = formatters(locale);
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<DriverStatus | "">("");
  const rows = useMemo(() => filterDrivers(drivers, query, status, tx), [drivers, query, status, tx]);
  const page = useLoadMore(rows, REGISTER_PAGE_SIZE, `${query}|${status}`);
  const columns = [copy.columns.driver, copy.columns.branch, copy.columns.status, copy.columns.current, copy.columns.today, copy.columns.lastTrip];

  return (
    <Card as="section" kind="page" span titleId="drivers-title" title={copy.listTitle} description={fill(copy.shown, { shown: format.number(rows.length), total: format.number(drivers.length) })} descriptionLive aria-labelledby="drivers-title">
      <div className="fleet-filters">
        <label className="field compact">
          {copy.search}
          <input className="input" type="search" value={query} placeholder={copy.search} onChange={(event) => setQuery(event.currentTarget.value)} />
        </label>
        <label className="field compact">
          {copy.statusFilter}
          <select className="select" value={status} onChange={(event) => setStatus(event.currentTarget.value as DriverStatus | "")}>
            <option value="">{copy.allStatuses}</option>
            {STATUSES.map((value) => <option key={value} value={value}>{copy.statuses[value]}</option>)}
          </select>
        </label>
      </div>
      {drivers.length === 0 ? <p className="empty-state">{copy.empty}</p> : rows.length === 0 ? <p className="empty-state">{copy.noMatch}</p> : (
        <>
          <div className="table-scroll table-cards">
            <table className="table-fit" style={{ ["--table-min-width" as string]: "980px", ["--table-fit-min" as string]: "820px" }}>
              <thead><tr>{columns.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
              <tbody id="drivers-rows">
                {page.visible.map((driver) => {
                  const href = `/drivers/${driver.id}`;
                  return (
                    <tr key={driver.id} className="is-clickable" onClick={() => router.push(href)}>
                      <td>
                        <span className="cell-primary">
                          <Link href={href} onClick={(event) => event.stopPropagation()}><strong><bdi>{driver.name}</bdi></strong></Link>
                          {driver.phone ? <small dir="ltr">{driver.phone}</small> : null}
                        </span>
                      </td>
                      <td data-label={columns[1]}>{tx(driver.branch) ?? copy.none}</td>
                      <td data-label={columns[2]}><span className={`status sm ${DRIVER_STATUS_TONE[driver.status]}`}>{copy.statuses[driver.status]}</span></td>
                      <td data-label={columns[3]}>{driver.currentTrip ? (
                        <span className="cell-primary">
                          <Link href={`/trips/${driver.id}`} onClick={(event) => event.stopPropagation()}><bdi>{tx(driver.currentTrip.destination) ?? copy.none}</bdi></Link>
                          <small>{[driver.currentTrip.vehicle, format.time(driver.currentTrip.startedAt)].filter(Boolean).join(" · ")}</small>
                        </span>
                      ) : <span className="cell-muted">{copy.none}</span>}</td>
                      <td data-label={columns[4]}>{fill(copy.today, { trips: format.number(driver.tripsToday), km: format.number(driver.kmToday) })}</td>
                      <td data-label={columns[5]}>{format.dateTime(driver.lastTripAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {page.hasMore ? <LoadMoreButton messages={messages} onClick={page.more} shown={format.number(page.visible.length)} total={format.number(rows.length)} controls="drivers-rows" /> : null}
        </>
      )}
    </Card>
  );
}
