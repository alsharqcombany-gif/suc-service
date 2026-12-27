import { UserText } from "@/components/i18n/content-text";
import Link from "next/link";
import { fill, formatters } from "@/components/fleet/format";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import type { DriverVehicle } from "@/features/driver/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";

/**
 * Driver "Vehicle" page (2026-12-10): the vehicle assigned to the Driver for a
 * trip — the ongoing trip's, else an open assigned task's, else the latest
 * trip's — with its stored details. `vehicle` is undefined when loading failed.
 */
export function DriverVehicleView({ locale, messages, vehicle }: Readonly<{ locale: Locale; messages: Messages; vehicle: DriverVehicle | null | undefined }>) {
  const copy = messages.driver.vehicle;
  const format = formatters(locale);
  const statuses = messages.fleet.vehicleStatuses as Record<string, string>;
  const startHref = vehicle?.source === "task" && vehicle.taskId ? `/trips?task=${vehicle.taskId}` : "/trips";

  return (
    <>
      <DashboardHeader title={messages.navigation.fieldPages.vehicle} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />
      <Card as="article" aria-labelledby="driver-vehicle-title">{vehicle === undefined ? (
          <div className="empty-state centered" role="alert"><strong>{messages.fleet.common.loadError}</strong><Link className="btn" href="/vehicle">{messages.fleet.common.retry}</Link></div>
        ) : vehicle === null ? (
          <div className="empty-state centered">
            <strong id="driver-vehicle-title">{copy.none}</strong>
            <p>{copy.noneHint}</p>
            <Link className="btn primary" href="/trips">{copy.startTrip}</Link>
          </div>
        ) : (
          <>
            <header className="panel-head">
              <div className="panel-title">
                <h2 id="driver-vehicle-title">{vehicle.description ? <UserText text={vehicle.description} /> : vehicle.plate}</h2>
                <p>{copy.sources[vehicle.source]}</p>
              </div>
              <span className={`status sm ${vehicle.status === "operational" ? "tone-success" : "tone-warning"}`}>{statuses[vehicle.status] ?? vehicle.status}</span>
            </header>
            <dl className="info-grid branch-profile-facts fleet-panel-note">
              <div><dt>{copy.plate}</dt><dd>{vehicle.plate}</dd></div>
              <div><dt>{copy.model}</dt><dd>{vehicle.description ? <UserText text={vehicle.description} /> : "—"}</dd></div>
              <div><dt>{copy.branch}</dt><dd>{vehicle.branch ? <UserText text={vehicle.branch} /> : "—"}</dd></div>
              <div><dt>{copy.supervisor}</dt><dd>{vehicle.supervisor ?? "—"}</dd></div>
              <div><dt>{copy.lastOdometer}</dt><dd>{vehicle.lastOdometerKm !== null ? fill(copy.km, { km: format.number(vehicle.lastOdometerKm) }) : "—"}</dd></div>
              <div><dt>{copy.lastTrip}</dt><dd>{vehicle.lastTripAt ? format.dateTime(vehicle.lastTripAt) : "—"}</dd></div>
            </dl>
            {vehicle.source !== "trip" ? (
              <div className="form-actions fleet-panel-note"><Link className="btn primary" href={startHref}>{copy.startTrip}</Link></div>
            ) : null}
          </>
        )}</Card>
    </>
  );
}
