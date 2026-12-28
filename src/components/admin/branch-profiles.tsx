import { getContentText } from "@/features/translation/server";
import { Avatar } from "@/components/people/avatar";
import { RATING_MAX } from "@/features/excellence/model";
import "server-only";
import Link from "next/link";
import type { ReactNode } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { VehicleDetailView } from "@/components/followup/vehicle-detail";
import { branchHref, initialsOf } from "@/components/admin/branch-people";
import { loadBranchPerson, loadBranchPersonTask, loadBranchVehicle, type BranchPerson, type BranchPersonTask } from "@/features/branches/profiles";
import { taskTypeName } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { BackIcon } from "@/components/fleet/modal-icons";
import { BackLink as HistoryBackLink } from "@/components/layout/back-link";
import { Card } from "@/components/layout/card";
import { LinkRow } from "@/components/layout/link-row";
import { WorkReportDetails } from "@/components/worker/work-report-details";
import { pickedChoice, shiftChoices, shiftOption } from "@/features/availability/model";
import { PersonManageControls } from "@/components/admin/person-manage-controls";
import { loadPersonManagement, type PersonManagement } from "@/features/branches/person-management";
import { profileBranchRule } from "@/lib/roles";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Profile pages opened from the Admin branch page (`/branches/{branch}/team/{user}`
 * and `/branches/{branch}/vehicles/{vehicle}`), modeled on the Admin prototype's
 * employee and vehicle pages. Loaders authorize `branches:manage`.
 */

type Base = Readonly<{ locale: Locale; messages: Messages; branchId: string }>;
/** The viewing Admin, when they hold `accounts:manage` (edit, remove, suspend, delete). */
type Manager = Readonly<{ viewerId: string }>;

const VEHICLE_TONE: Readonly<Record<string, string>> = { operational: "tone-success", in_maintenance: "tone-warning", needs_follow_up: "tone-info" };
const TASK_TONE: Readonly<Record<string, string>> = { in_progress: "tone-info", pending: "tone-warning", approved: "tone-success", rejected: "tone-danger", recorded: "tone-success", cancelled: "tone-neutral" };

function Message({ title, description, action, alert = false }: Readonly<{ title: string; description?: string; action?: ReactNode; alert?: boolean }>) {
  return (
    <Card as="article" span><div className="empty-state centered" role={alert ? "alert" : "status"}>
        <strong>{title}</strong>
        {description ? <p>{description}</p> : null}
        {action}
      </div></Card>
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

export async function BranchPersonPage({ locale, messages, branchId, userId, manager }: Base & Readonly<{ userId: string; manager: Manager | null }>) {
  const result = await loadBranchPerson(branchId, userId);
  if (!result.ok) return <TranslatedContent locale={locale}><Failure messages={messages} reason={result.reason} href={`/branches/${branchId}/team/${userId}`} /></TranslatedContent>;
  const copy = messages.branchProfiles.person;
  if (!result.value) {
    return <Message title={copy.notFoundTitle} description={copy.notFoundDescription} action={<BackLink messages={messages} branchId={branchId} />} />;
  }
  const management = manager ? await loadPersonManagement(result.value.branchId, result.value.member.id, result.value.systemRole === "supervisor") : null;
  return <TranslatedContent locale={locale}><PersonProfile locale={locale} messages={messages} person={result.value} management={management && manager ? { ...management, viewerId: manager.viewerId } : null} /></TranslatedContent>;
}

function roleLabel(messages: Messages, person: BranchPerson): string {
  const { member, systemRole } = person;
  if (systemRole) return messages.navigation.roles[systemRole];
  const directory = messages.branchDirectory;
  return member.branchSupervisor ? directory.teamBranchSupervisor : member.vehicles > 0 ? directory.teamVehicleSupervisor : "—";
}

async function PersonProfile({ locale, messages, person, management }: Readonly<{ locale: Locale; messages: Messages; person: BranchPerson; management: (PersonManagement & Manager) | null }>) {
  const tx = await getContentText(locale, person);
  const copy = messages.branchProfiles.person;
  const profiles = messages.branchProfiles;
  const format = formatters(locale);
  const { member } = person;
  const role = roleLabel(messages, person);
  const missing = copy.notRecorded;
  const isWorker = person.systemRole === "worker";
  const shiftOptions = person.shifts?.flatMap(shiftChoices).map((choice) => shiftOption(choice, locale, tx)) ?? null;
  const choice = person.pickedShift && pickedChoice(person.pickedShift);
  const facts: [string, ReactNode][] = [
    [copy.facts.name, member.name],
    [copy.facts.role, role],
    [copy.facts.branch, tx(person.branchName)],
    [copy.facts.age, person.age === null ? missing : fill(copy.ageValue, { age: format.number(person.age) })],
    [copy.facts.phone, person.phone ? <span dir="ltr">{person.phone}</span> : missing],
    [copy.facts.email, person.email ? <span dir="ltr">{person.email}</span> : missing],
    [copy.facts.shift, choice ? shiftOption(choice, locale, tx).label : tx(person.pickedShift?.shift.names[locale] ?? person.shift) ?? missing],
    ...(isWorker ? [[copy.facts.rating, person.rating ? fill(copy.ratingValue, { value: format.number(Math.round(person.rating.average * 10) / 10), count: format.number(person.rating.count) }) : profiles.noRating] as [string, ReactNode]] : []),
  ];
  const vehicleStatus = (status: string) => messages.fleet.vehicleStatuses[status as keyof typeof messages.fleet.vehicleStatuses] ?? status;

  return (
    <>
      <section className="page-heading fleet-detail-head" aria-labelledby="branch-person-title">
        <div>
          <BackLink messages={messages} branchId={person.branchId} />
          <h1 id="branch-person-title">{fill(copy.title, { name: member.name })}</h1>
          <p>{[role, tx(person.branchName)].join(" · ")}</p>
        </div>
      </section>

      <Card className="branch-profile-overview" aria-label={copy.overview}><div className="branch-profile-hero">
          <Avatar className="avatar branch-profile-avatar" url={member.avatarUrl} fallback={initialsOf(member.name)} />
          <div>
            <h2>{member.name}</h2>
            <p>{[role, tx(person.branchName)].join(" · ")}</p>
          </div>
          {management ? (
            <PersonManageControls locale={locale} messages={messages} branchId={person.branchId} userId={member.id} name={member.name}
              backHref={branchHref(person.branchId)} branchRule={person.systemRole ? profileBranchRule(person.systemRole) : null}
              homeBranchId={person.homeBranchId} branches={management.branches} shifts={shiftOptions} shiftId={choice?.id ?? null}
              vehicles={management.vehicles} account={management.account} accountUnknown={management.accountUnknown}
              protectedAccount={member.id === management.viewerId || person.systemRole === "developer"} />
          ) : null}
        </div><dl className="info-grid branch-profile-facts">
          {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl></Card>

      {person.tasks !== null ? (
        <Card span compact title={copy.tasksTitle} description={copy.tasksDescription}>{person.tasks.length === 0 ? <p className="empty-state">{copy.noTasks}</p> : (
            <div className="table-scroll table-cards">
              <table style={{ ["--table-min-width" as string]: "720px" }}>
                <thead><tr>{Object.values(copy.taskColumns).map((label) => <th key={label} scope="col">{label}</th>)}<th scope="col"><span className="sr-only">{copy.viewTask}</span></th></tr></thead>
                <tbody>
                  {person.tasks.map((task) => (
                    // Opens the task itself, read-only (user request 2026-12-27).
                    <LinkRow key={task.id} href={personTaskHref(person.branchId, member.id, task.id)}>
                      <td><Link href={personTaskHref(person.branchId, member.id, task.id)}><strong>{tx(task.title) ?? (task.taskType ? tx(taskTypeName(task.taskType, task.taskTypeNames, locale, messages.monitor.taskTypes)) : messages.monitor.work.voiceDescription)}</strong></Link></td>
                      <td data-label={copy.taskColumns.vehicle}><bdi>{task.plate ?? "—"}</bdi></td>
                      <td data-label={copy.taskColumns.date}>{format.dateTime(task.completedAt ?? task.createdAt)}</td>
                      <td data-label={copy.taskColumns.status}><span className={`status sm ${TASK_TONE[task.status] ?? "tone-neutral"}`}>{messages.monitor.work.statuses[task.status]}</span></td>
                      <td data-label={copy.taskColumns.rating} className={task.rating === null ? "cell-muted" : "num"}>{task.rating === null ? "—" : `${format.number(task.rating)} / ${format.number(RATING_MAX)}`}</td>
                      <td className="cell-action"><span className="text-link" aria-hidden="true">{copy.viewTask}</span></td>
                    </LinkRow>
                  ))}
                </tbody>
              </table>
            </div>
          )}</Card>
      ) : null}

      {person.vehicles.length > 0 || member.vehicles > 0 || member.branchSupervisor ? (
        <Card span compact title={copy.vehiclesTitle} description={copy.vehiclesDescription}>{person.vehicles.length === 0 ? <p className="empty-state">{copy.noVehicles}</p> : (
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
                      <td data-label={copy.vehicleColumns.description}>{tx(vehicle.description) ?? "—"}</td>
                      <td data-label={copy.vehicleColumns.branch}>{tx(vehicle.branchName) ?? "—"}</td>
                      <td data-label={copy.vehicleColumns.status}><span className={`status sm ${VEHICLE_TONE[vehicle.status] ?? "tone-neutral"}`}>{vehicleStatus(vehicle.status)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}</Card>
      ) : null}

      <Card span compact title={copy.tripsTitle} description={copy.tripsDescription}>{person.trips.length === 0 ? <p className="empty-state">{copy.noTrips}</p> : (
          <div className="table-scroll table-cards">
            <table style={{ ["--table-min-width" as string]: "720px" }}>
              <thead><tr>{Object.values(copy.tripColumns).map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
              <tbody>
                {person.trips.map((trip) => (
                  <tr key={trip.id}>
                    <td><strong>{trip.number !== null ? `TR-${trip.number}` : "—"}</strong></td>
                    <td data-label={copy.tripColumns.vehicle}><bdi>{trip.plate ?? "—"}</bdi></td>
                    <td data-label={copy.tripColumns.destination}>{tx(trip.destination) ?? "—"}</td>
                    <td data-label={copy.tripColumns.time}>{`${format.dateTime(trip.startedAt)}${trip.endedAt ? ` → ${format.dateTime(trip.endedAt)}` : ""}`}</td>
                    <td data-label={copy.tripColumns.status}><span className={`status sm ${trip.endedAt ? "tone-success" : "tone-info"}`}>{trip.endedAt ? copy.tripDone : copy.tripActive}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}</Card>
    </>
  );
}

const personHref = (branchId: string, userId: string) => `/branches/${branchId}/team/${userId}`;
const personTaskHref = (branchId: string, userId: string, taskId: string) => `${personHref(branchId, userId)}/tasks/${taskId}`;

/** One recorded task of a team member, read-only: the same details Follow-up reviews. */
export async function BranchPersonTaskPage({ locale, messages, branchId, userId, taskId }: Base & Readonly<{ userId: string; taskId: string }>) {
  const result = await loadBranchPersonTask(branchId, userId, taskId);
  if (!result.ok) return <Failure messages={messages} reason={result.reason} href={personTaskHref(branchId, userId, taskId)} />;
  const copy = messages.branchProfiles.person;
  if (!result.value) {
    return <Message title={copy.taskNotFoundTitle} description={copy.taskNotFoundDescription} action={<HistoryBackLink className="back-link branch-detail-back" href={personHref(branchId, userId)} label={copy.backToPerson} backLabel={messages.common.back}><BackIcon /></HistoryBackLink>} />;
  }
  return <TranslatedContent locale={locale}><PersonTask locale={locale} messages={messages} task={result.value} now={new Date().getTime()} /></TranslatedContent>;
}

async function PersonTask({ locale, messages, task, now }: Readonly<{ locale: Locale; messages: Messages; task: BranchPersonTask; now: number }>) {
  const { branchId, member, report } = task;
  const tx = await getContentText(locale, report);
  const copy = messages.branchProfiles.person;
  const title = report.taskType ? tx(taskTypeName(report.taskType, report.taskTypeNames, locale, messages.monitor.taskTypes)) : tx(report.title) ?? messages.monitor.work.voiceDescription;
  return (
    <>
      <section className="page-heading fleet-detail-head" aria-labelledby="branch-person-task-title">
        <div>
          <HistoryBackLink className="back-link branch-detail-back" href={personHref(branchId, member.id)} label={copy.backToPerson} backLabel={messages.common.back}><BackIcon /></HistoryBackLink>
          <h1 id="branch-person-task-title">{title}</h1>
          <p>{member.name}{report.vehicle ? <> · <bdi>{report.vehicle}</bdi></> : null}</p>
        </div>
        <span className={`status ${report.transferred ? "tone-warning" : TASK_TONE[report.status] ?? "tone-neutral"}`}>{report.transferred ? messages.faults.transferredStatus : messages.monitor.work.statuses[report.status]}</span>
      </section>
      <Card as="article" kind="content" span className="worker-task-card" aria-labelledby="branch-person-task-title">
        <div className="worker-task-card-body"><WorkReportDetails locale={locale} messages={messages} report={report} now={now} /></div>
      </Card>
    </>
  );
}

export async function BranchVehiclePage({ locale, messages, branchId, vehicleId, canSave }: Base & Readonly<{ vehicleId: string; canSave: boolean }>) {
  const result = await loadBranchVehicle(branchId, vehicleId);
  if (!result.ok) return <TranslatedContent locale={locale}><Failure messages={messages} reason={result.reason} href={`/branches/${branchId}/vehicles/${vehicleId}`} /></TranslatedContent>;
  const copy = messages.branchProfiles;
  if (!result.value) {
    return <Message title={copy.vehicleNotFoundTitle} description={copy.vehicleNotFoundDescription} action={<BackLink messages={messages} branchId={branchId} />} />;
  }
  return (
    <TranslatedContent locale={locale}>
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
    </TranslatedContent>
  );
}
