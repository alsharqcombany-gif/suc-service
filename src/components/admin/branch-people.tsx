import { UserText } from "@/components/i18n/content-text";
import type { ReactNode } from "react";
import { Avatar } from "@/components/people/avatar";
import Link from "next/link";
import { fill, formatters } from "@/components/fleet/format";
import type { BranchTeamMember, BranchVehicle } from "@/features/branches/detail";
import type { PersonRating } from "@/features/branches/profiles";
import type { Availability } from "@/features/availability/model";
import { cardCode } from "@/features/maintenance/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/**
 * Team member and vehicle cards of the Admin branch page (prototype
 * `#branch/…`), each opening its profile page. No hooks: shared by the client
 * branch page and the server profile page.
 */

/** The Admin branch page with this branch open. */
export const branchHref = (branchId: string) => `/branches?branch=${encodeURIComponent(branchId)}`;

/** Up to two initials, e.g. "علي الشمري" → "ع ا". */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter((part) => part && part !== "—");
  if (parts.length === 0) return "?";
  return parts.slice(0, 2).map((part) => [...part][0]).join(" ");
}

export function RatingChip({ rating, messages, locale }: Readonly<{ rating: PersonRating | null; messages: Messages; locale: Locale }>) {
  const copy = messages.branchProfiles;
  const value = rating ? formatters(locale).number(Math.round(rating.average * 10) / 10) : "—";
  return (
    <span className="branch-rating-chip" title={rating ? undefined : copy.noRating} aria-label={`${copy.rating}: ${rating ? value : copy.noRating}`}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2.8 2.8 5.7 6.3.9-4.55 4.43 1.07 6.27L12 17.15 6.38 20.1l1.07-6.27L2.9 9.4l6.3-.9z" /></svg>
      <strong>{value}</strong>
    </span>
  );
}

/** The two live statuses beside a person's rating: available or not (tasks and trips), working or not (their shift). */
function StatusChips({ status, messages, locale }: Readonly<{ status: Availability; messages: Messages; locale: Locale }>) {
  const copy = messages.operations.availability;
  const next = status.nextShiftAt ? fill(copy.nextShift, { time: formatters(locale).dateTime(status.nextShiftAt) }) : copy.noShiftPicked;
  return (
    <span className="branch-person-status">
      {status.working ? <span className={`status sm ${status.available ? "tone-success" : "tone-warning"}`}>{status.available ? copy.available : copy.busy}</span> : null}
      <span className={`status sm ${status.working ? "tone-success" : "tone-neutral"}`} title={status.working ? undefined : next}>{status.working ? copy.working : copy.notWorking}</span>
    </span>
  );
}

type Shared = Readonly<{ branchId: string; locale: Locale; messages: Messages }>;

export function TeamMemberCard({ branchId, locale, messages, member, rating, roleLabel }: Shared & Readonly<{ member: BranchTeamMember; rating: PersonRating | null; roleLabel: string }>) {
  return (
    <Link className="branch-entity-card branch-person-card" href={`/branches/${branchId}/team/${member.id}`} aria-label={fill(messages.branchProfiles.openPerson, { name: member.name })}>
      <Avatar className="avatar branch-person-avatar" url={member.avatarUrl} fallback={initialsOf(member.name)} />
      <span className="branch-person-copy">
        <strong>{member.name}</strong>
        <small>{roleLabel || "—"}</small>
      </span>
      {member.availability ? <StatusChips status={member.availability} messages={messages} locale={locale} /> : null}
      {member.role === "worker" ? <RatingChip rating={rating} messages={messages} locale={locale} /> : null}
    </Link>
  );
}

const VEHICLE_TONE: Readonly<Record<string, string>> = { operational: "tone-success", in_maintenance: "tone-warning", needs_follow_up: "tone-info" };

export function VehicleCard({ branchId, locale, messages, vehicle }: Shared & Readonly<{ vehicle: BranchVehicle }>) {
  const copy = messages.branchProfiles;
  const fleet = messages.fleet;
  const format = formatters(locale);
  const status = fleet.vehicleStatuses[vehicle.status as keyof typeof fleet.vehicleStatuses] ?? vehicle.status;
  const facts: [string, ReactNode][] = [
    [copy.vehicleFacts.supervisor, vehicle.supervisor ?? "—"],
    [copy.vehicleFacts.center, vehicle.card?.centerName ? <UserText key="center" text={vehicle.card.centerName} /> : "—"],
    [copy.vehicleFacts.card, vehicle.card ? cardCode(vehicle.card.number) : "—"],
    [copy.vehicleFacts.updated, format.date(vehicle.updatedAt)],
  ];
  return (
    <Link className="branch-entity-card branch-vehicle-card" href={`/branches/${branchId}/vehicles/${vehicle.id}`} aria-label={fill(copy.openVehicle, { plate: vehicle.plate })}>
      <span className="branch-vehicle-head">
        <span className="branch-vehicle-title">
          <strong dir="auto">{vehicle.plate}</strong>
          <small dir="auto">{vehicle.description ? <UserText text={vehicle.description} /> : "—"}</small>
        </span>
        <span className={`status sm no-dot ${VEHICLE_TONE[vehicle.status] ?? "tone-neutral"}`}>{status}</span>
      </span>
      <span className="branch-vehicle-facts">
        {facts.map(([label, value]) => (
          <span key={label}>
            <small>{label}</small>
            <strong>{value}</strong>
          </span>
        ))}
      </span>
    </Link>
  );
}
