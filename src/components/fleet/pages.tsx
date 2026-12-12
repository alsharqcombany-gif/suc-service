import "server-only";
import Link from "next/link";
import { hasPermission, permissionsForRole, type Permission } from "@/features/auth/permissions";
import type { CurrentUser } from "@/features/auth/session";
import { loadCardDetail, loadCardsWorkspace, listBranchOptions, listCenterOptions, reportMaintenanceError, type Actor } from "@/features/maintenance/server";
import { loadWorkshop, loadWorkshops, reportWorkshopError } from "@/features/workshops/server";
import { tripScopeOf } from "@/features/trips/model";
import { listBranchDrivers, reportAssignmentError } from "@/features/assignments/server";
import { AssignDriverButton } from "@/components/assignments/transport-dialog";
import { DriverTrips } from "@/components/driver/driver-trips";
import { loadMyTrips, reportTripsError } from "@/features/trips/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { CardDetailView } from "./card-detail";
import { CardsWorkspace } from "./cards-workspace";
import { WorkerTrips } from "@/components/worker/worker-trips";
import { MyTripsWorkspace } from "./my-trips-workspace";
import { WorkshopDetailView } from "./workshop-detail";
import { WorkshopsWorkspace } from "./workshops-workspace";
import { BackIcon } from "@/components/fleet/modal-icons";

/**
 * Server entry points for the Maintenance Supervisor modules. Each checks
 * its feature permission (the route already checked `dashboard:supervisor`),
 * loads data on the server, and renders an error state with a retry link if
 * loading fails.
 */

type Base = Readonly<{ locale: Locale; messages: Messages; user: CurrentUser }>;

function actorOf(user: CurrentUser): Actor {
  return { id: user.id, unrestricted: user.role === "developer" };
}

function allowed(user: CurrentUser, permission: Permission): boolean {
  return hasPermission(user.role, permission);
}

function Message({ title, description, action }: Readonly<{ title: string; description?: string; action?: React.ReactNode }>) {
  return (
    <article className="panel span-all">
      <div className="empty-state centered" role="status">
        <strong>{title}</strong>
        {description ? <p>{description}</p> : null}
        {action}
      </div>
    </article>
  );
}

function LoadError({ messages, href }: Readonly<{ messages: Messages; href: string }>) {
  return <Message title={messages.fleet.common.loadError} action={<Link className="btn" href={href}>{messages.fleet.common.retry}</Link>} />;
}

function Forbidden({ messages }: Readonly<{ messages: Messages }>) {
  return <Message title={messages.fleet.cardErrors.forbidden} />;
}

export function FleetLoading({ messages }: Readonly<{ messages: Messages }>) {
  return (
    <article className="panel span-all" aria-busy="true">
      <div className="empty-state centered" role="status"><strong>{messages.fleet.common.loading}</strong></div>
    </article>
  );
}

/** Runs a loader; `null` means it failed (already reported). */
async function attempt<T>(source: (error: unknown) => void, load: () => Promise<T>): Promise<{ value: T } | null> {
  try {
    return { value: await load() };
  } catch (error) {
    source(error);
    return null;
  }
}

export async function CardsPage({ locale, messages, user }: Base) {
  if (!allowed(user, "maintenance:manage")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportMaintenanceError("page", error), () => loadCardsWorkspace(actorOf(user)));
  if (!result) return <LoadError messages={messages} href={`/maintenance-cards`} />;
  return <CardsWorkspace locale={locale} messages={messages} data={result.value} />;
}

export async function CardDetailPage({ locale, messages, user, cardId }: Base & Readonly<{ cardId: string }>) {
  if (!allowed(user, "maintenance:manage")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportMaintenanceError("detailPage", error), async () => {
    const client = createSupabaseAdminClient();
    const [card, branches, centers] = await Promise.all([loadCardDetail(actorOf(user), cardId), listBranchOptions(client), listCenterOptions(client)]);
    return { card, branches, centers, generatedAt: new Date().toISOString() };
  });
  if (!result) return <LoadError messages={messages} href={`/maintenance-cards/${cardId}`} />;
  const { card, branches, centers, generatedAt } = result.value;
  // Driver transport (2026-12-10): only from an open card; Drivers of the supervisor's own branch.
  const canTransport = card !== null && card.stage !== "closed" && allowed(user, "tasks:assign-transport");
  const drivers = canTransport
    ? await listBranchDrivers(user.branchId).catch((error: unknown) => { reportAssignmentError("drivers", error); return null; })
    : null;
  if (!card) {
    return (
      <Message
        title={messages.fleet.detail.notFoundTitle}
        description={messages.fleet.detail.notFoundDescription}
        action={<Link className="btn" href={`/maintenance-cards`}><BackIcon />{messages.fleet.detail.back}</Link>}
      />
    );
  }
  return (
    <CardDetailView
      locale={locale}
      messages={messages}
      card={card}
      branches={branches}
      centers={centers}
      generatedAt={generatedAt}
      canUploadPhotos={allowed(user, "maintenance-photos:upload")}
      actions={canTransport ? (
        <AssignDriverButton
          cardId={card.id}
          cardNumber={card.number}
          plate={card.plate}
          drivers={drivers}
          messages={messages}
          defaultPurpose={card.stage === "detected" || card.stage === "to_workshop" ? "toWorkshop" : "fromWorkshop"}
        />
      ) : undefined}
    />
  );
}

export async function WorkshopsPage({ locale, messages, user }: Base) {
  if (!allowed(user, "workshops:manage")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportWorkshopError("page", error), () => loadWorkshops(actorOf(user)));
  if (!result) return <LoadError messages={messages} href={`/workshops`} />;
  return <WorkshopsWorkspace locale={locale} messages={messages} data={result.value} />;
}

export async function WorkshopDetailPage({ locale, messages, user, workshopId }: Base & Readonly<{ workshopId: string }>) {
  if (!allowed(user, "workshops:manage")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportWorkshopError("detailPage", error), async () => ({ detail: await loadWorkshop(actorOf(user), workshopId), generatedAt: new Date().toISOString() }));
  if (!result) return <LoadError messages={messages} href={`/workshops/${workshopId}`} />;
  const { detail, generatedAt } = result.value;
  if (!detail) {
    return (
      <Message
        title={messages.fleet.workshopDetail.notFoundTitle}
        description={messages.fleet.workshopDetail.notFoundDescription}
        action={<Link className="btn" href={`/workshops`}><BackIcon />{messages.fleet.workshopDetail.back}</Link>}
      />
    );
  }
  return <WorkshopDetailView locale={locale} messages={messages} detail={detail} generatedAt={generatedAt} />;
}

export async function MyTripsPage({ locale, messages, user, taskId }: Base & Readonly<{ taskId?: string }>) {
  if (!allowed(user, "trips:own")) return <Forbidden messages={messages} />;
  const scope = tripScopeOf(permissionsForRole(user.role), user.role);
  const result = await attempt((error) => reportTripsError("page", error), () => loadMyTrips(actorOf(user), undefined, scope, user.branchId));
  if (!result) return <LoadError messages={messages} href={`/trips`} />;
  // Driver: start with vehicle and odometer (from an assigned task or a branch vehicle), end with the arrival reading.
  if (scope === "driver") return <DriverTrips locale={locale} messages={messages} data={result.value} initialTaskId={taskId ?? null} />;
  // Worker (scope "own"): the trip log from the Worker prototype.
  if (scope === "own") return <WorkerTrips locale={locale} messages={messages} data={result.value} />;
  return <MyTripsWorkspace locale={locale} messages={messages} data={result.value} canStart={allowed(user, "tracking:report")} />;
}
