import "server-only";
import Link from "next/link";
import type { ReactNode } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { VehicleDetailView } from "@/components/followup/vehicle-detail";
import { branchHref, initialsOf, RatingChip } from "@/components/admin/branch-people";
import { loadBranchPerson, loadBranchVehicle, type BranchPerson } from "@/features/branches/profiles";
import { taskTypeName } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { BackIcon } from "@/components/fleet/modal-icons";
import { BackLink as HistoryBackLink } from "@/components/layout/back-link";

/**
 * Profile pages opened from the Admin branch page (`/branches/{branch}/team/{user}`
 * and `/branches/{branch}/vehicles/{vehicle}`), modeled on the Admin prototype's
 * employee and vehicle pages. Loaders authorize `branches:manage`.
 */

type Base = Readonly<{ locale: Locale; messages: Messages; branchId: string }>;

const VEHICLE_TONE: Readonly<Record<string, string>> = { operational: "tone-success", in_maintenance: "tone-warning", needs_follow_up: "tone-info" };
const TASK_TONE: Readonly<Record<string, string>> = { in_progress: "tone-info", pending: "tone-warning", approved: "tone-success", rejected: "tone-danger", cancelled: "tone-neutral" };

function Message({ title, description, action, alert = false }: Readonly<{ title: string; description?: string; action?: ReactNode; alert?: boolean }>) {
  return (
    <article className="panel span-all">
      <div className="empty-state centered" role={alert ? "alert" : "status"}>
        <strong>{title}</strong>
        {description ? <p>{description}</p> : null}
        {action}
      </div>
    </article>
  );
}

function Failure({ messages, reason, href }: Readonly<{ messages: Messages; reason: "forbidden" | "unavailable"; href: string }>) {
  const copy = messages.branchProfiles;
  return reason === "forbidden"
    ? <Message title={messages.branchDirectory.formErrors.forbidden} />
    : <Message alert title={copy.loadError} action={<Link className="btn" href={href}>{copy.retry}</Link>} />;
}

function BackLink({ messages, branchId }: Readonly<{ messages: Messages; branchId: string }>) {
  return <HistoryBackLink className="back-link branch-detail-back" href={branchHref(branchId)} label={messages.branchProfiles.backToBranch} backLabel={messages.common.back}><BackIcon /></HistoryBackLink>;
}

export async function BranchPersonPage({ locale, messages, branchId, userId }: Base & Readonly<{ userId: string }>) {
  const result = await loadBranchPerson(branchId, userId);
  if (!result.ok) return <Failure messages={messages} reason={result.reason} href={`/branches/${branchId}/team/${userId}`} />;
  const copy = messages.branchProfiles.person;
  if (!result.value) {
    return <Message title={copy.notFoundTitle} description={copy.notFoundDescription} action={<BackLink messages={messages} branchId={branchId} />} />;
  }
  return <PersonProfile locale={locale} messages={messages} person={result.value} />;
}

function roleLabel(messages: Messages, person: BranchPerson): string {
  const { member, systemRole } = person;
  if (systemRole) return messages.navigation.roles[systemRole];
  const directory = messages.branchDirectory;
  return member.branchSupervisor ? directory.teamBranchSupervisor : member.vehicles > 0 ? directory.teamVehicleSupervisor : "—";
}

function PersonProfile({ locale, messages, person }: Readonly<{ locale: Locale; messages: Messages; person: BranchPerson }>) {
  const copy = messages.branchProfiles.person;
  const profiles = messages.branchProfiles;
  const format = formatters(locale);
  const { member } = person;
  const role = roleLabel(messages, person);
  const missing = copy.notRecorded;
  const isWorker = person.systemRole === "worker";
  const facts: [string, ReactNode][] = [
    [copy.facts.name, member.name],
    [copy.facts.role, role],
    [copy.facts.branch, person.branchName],
    [copy.facts.age, person.age === null ? missing : fill(copy.ageValue, { age: format.number(person.age) })],
    [copy.facts.phone, person.phone ? <span dir="ltr">{person.phone}</span> : missing],
    [copy.facts.email, person.email ? <span dir="ltr">{person.email}</span> : missing],
    [copy.facts.shift, person.shift ?? missing],
    ...(isWorker ? [[copy.facts.rating, person.rating ? fill(copy.ratingValue, { value: format.number(Math.round(person.rating.average * 10) / 10), count: format.number(person.rating.count) }) : profiles.noRating] as [string, ReactNode]] : []),
  ];
  const vehicleStatus = (status: string) => messages.fleet.vehicleStatuses[status as keyof typeof messages.fleet.vehicleStatuses] ?? status;

  return (
    <>
      <section className="page-heading fleet-detail-head" aria-labelledby="branch-person-title">
        <div>
          <BackLink messages={messages} branchId={person.branchId} />
          <h1 id="branch-person-title">{fill(copy.title, { name: member.name })}</h1>
          <p>{[role, person.branchName].join(" · ")}</p>
        </div>
      </section>

      <section className="panel branch-profile-overview" aria-label={copy.overview}>
        <div className="branch-profile-hero">
          <span className="avatar branch-profile-avatar" aria-hidden="true">{initialsOf(member.name)}</span>
          <div>
            <h2>{member.name}</h2>
            <p>{[role, person.branchName].join(" · ")}</p>
          </div>
          {isWorker ? <RatingChip rating={person.rating} messages={messages} locale={locale} /> : null}
        </div>
        <dl className="info-grid branch-profile-facts">
          {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
      </section>

      {person.tasks !== null ? (
        <section className="panel span-all">
          <header className="panel-head compact"><div className="panel-title"><h2>{copy.tasksTitle}</h2><p>{copy.tasksDescription}</p></div></header>
          {person.tasks.length === 0 ? <p className="empty-state">{copy.noTasks}</p> : (
            <div className="table-scroll table-cards">
              <table style={{ ["--table-min-width" as string]: "720px" }}>
                <thead><tr>{Object.values(copy.taskColumns).map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
                <tbody>
                  {person.tasks.map((task) => (
                    <tr key={task.id}>
                      <td><strong>{task.title ?? (task.taskType ? taskTypeName(task.taskType, task.taskTypeNames, locale, messages.monitor.taskTypes) : messages.monitor.work.voiceDescription)}</strong></td>
                      <td data-label={copy.taskColumns.vehicle} dir="auto">{task.plate ?? "—"}</td>
                      <td data-label={copy.taskColumns.date}>{format.dateTime(task.completedAt ?? task.createdAt)}</td>
                      <td data-label={copy.taskColumns.status}><span className={`status sm ${TASK_TONE[task.status] ?? "tone-neutral"}`}>{messages.monitor.work.statuses[task.status]}</span></td>
                      <td data-label={copy.taskColumns.rating} className={task.rating === null ? "cell-muted" : "num"}>{task.rating === null ? "—" : `${format.number(task.rating)} / 5`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {person.vehicles.length > 0 || member.vehicles > 0 || member.branchSupervisor ? (
        <section className="panel span-all">
          <header className="panel-head compact"><div className="panel-title"><h2>{copy.vehiclesTitle}</h2><p>{copy.vehiclesDescription}</p></div></header>
          {person.vehicles.length === 0 ? <p className="empty-state">{copy.noVehicles}</p> : (
            <div className="table-scroll table-cards">
              <table style={{ ["--table-min-width" as string]: "640px" }}>
                <thead><tr>{Object.values(copy.vehicleColumns).map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
                <tbody>
                  {person.vehicles.map((vehicle) => (
                    <tr key={vehicle.id}>
                      <td>
                        {vehicle.branchId
                          ? <Link href={`/branches/${vehicle.branchId}/vehicles/${vehicle.id}`}><strong dir="auto">{vehicle.plate}</strong></Link>
                          : <strong dir="auto">{vehicle.plate}</strong>}
                      </td>
                      <td data-label={copy.vehicleColumns.description}>{vehicle.description ?? "—"}</td>
                      <td data-label={copy.vehicleColumns.branch}>{vehicle.branchName ?? "—"}</td>
                      <td data-label={copy.vehicleColumns.status}><span className={`status sm ${VEHICLE_TONE[vehicle.status] ?? "tone-neutral"}`}>{vehicleStatus(vehicle.status)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      <section className="panel span-all">
        <header className="panel-head compact"><div className="panel-title"><h2>{copy.tripsTitle}</h2><p>{copy.tripsDescription}</p></div></header>
        {person.trips.length === 0 ? <p className="empty-state">{copy.noTrips}</p> : (
          <div className="table-scroll table-cards">
            <table style={{ ["--table-min-width" as string]: "720px" }}>
              <thead><tr>{Object.values(copy.tripColumns).map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
              <tbody>
                {person.trips.map((trip) => (
                  <tr key={trip.id}>
                    <td><strong>{trip.number !== null ? `TR-${trip.number}` : "—"}</strong></td>
                    <td data-label={copy.tripColumns.vehicle} dir="auto">{trip.plate ?? "—"}</td>
                    <td data-label={copy.tripColumns.destination}>{trip.destination ?? "—"}</td>
                    <td data-label={copy.tripColumns.time}>{`${format.dateTime(trip.startedAt)}${trip.endedAt ? ` → ${format.dateTime(trip.endedAt)}` : ""}`}</td>
                    <td data-label={copy.tripColumns.status}><span className={`status sm ${trip.endedAt ? "tone-success" : "tone-info"}`}>{trip.endedAt ? copy.tripDone : copy.tripActive}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

export async function BranchVehiclePage({ locale, messages, branchId, vehicleId, canSave }: Base & Readonly<{ vehicleId: string; canSave: boolean }>) {
  const result = await loadBranchVehicle(branchId, vehicleId);
  if (!result.ok) return <Failure messages={messages} reason={result.reason} href={`/branches/${branchId}/vehicles/${vehicleId}`} />;
  const copy = messages.branchProfiles;
  if (!result.value) {
    return <Message title={copy.vehicleNotFoundTitle} description={copy.vehicleNotFoundDescription} action={<BackLink messages={messages} branchId={branchId} />} />;
  }
  return (
    <VehicleDetailView
      locale={locale}
      messages={messages}
      detail={result.value.detail}
      showMoney={result.value.showMoney}
      back={{ href: branchHref(result.value.branchId), label: copy.backToBranch }}
      // Each card opens its read-only page (`/cards/{id}`, 2026-12-17).
      canSave={canSave}
      canSaveCards={false}
    />
  );
}
