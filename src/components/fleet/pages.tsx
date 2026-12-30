import "server-only";
import Link from "next/link";
import { hasPermission, permissionsForRole, type Permission } from "@/features/auth/permissions";
import type { CurrentUser } from "@/features/auth/session";
import { loadCardDetail, loadCardsWorkspace, listCenterOptions, reportMaintenanceError, type Actor } from "@/features/maintenance/server";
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
import { CardDelayPanel } from "@/components/delays/card-delay-panel";
import { RoadIncidentsSection } from "@/components/delays/road-incidents-section";
import { loadCardDelays, reportDelayError } from "@/features/delays/server";
import { CardsWorkspace } from "./cards-workspace";
import { WorkerTrips } from "@/components/worker/worker-trips";
import { MyTripsWorkspace } from "./my-trips-workspace";
import { FieldOperationsPanel } from "@/components/supervisor/field-operations-panel";
import { loadPhotoCards, reportPhotoError } from "@/features/photos/server";
import { loadSupervisorField, reportTrackingError } from "@/features/tracking/server";
import { WorkshopDetailView } from "./workshop-detail";
import { WorkshopsWorkspace } from "./workshops-workspace";
import { listFaultCategories } from "@/features/maintenance/fault-types-server";
import { getFaultReport, listOpenFaultReports, reportFaultError } from "@/features/faults/server";
import { listVehicleServices, reportServiceError } from "@/features/vehicle-service/server";
import { isUuid } from "@/features/maintenance/model";
import { BackIcon } from "@/components/fleet/modal-icons";
import { Card } from "@/components/layout/card";
import { TranslatedContent } from "@/components/i18n/translated-content";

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
    <Card as="article" span><div className="empty-state centered" role="status">
        <strong>{title}</strong>
        {description ? <p>{description}</p> : null}
        {action}
      </div></Card>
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
    <Card as="article" span aria-busy="true"><div className="empty-state centered" role="status"><strong>{messages.fleet.common.loading}</strong></div></Card>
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

/** `faultId`: a fault report a notification opens (`?fault=`, 2026-12-22). */
export async function CardsPage({ locale, messages, user, faultId = null }: Base & Readonly<{ faultId?: string | null }>) {
  if (!allowed(user, "maintenance:manage")) return <Forbidden messages={messages} />;
  const actor = actorOf(user);
  // Fault reports (2026-12-22) fail on their own: the cards still show.
  const [result, faults, focused] = await Promise.all([
    attempt((error) => reportMaintenanceError("page", error), () => loadCardsWorkspace(actor)),
    listOpenFaultReports(actor).catch((error: unknown) => { reportFaultError("open", error); return null; }),
    faultId && isUuid(faultId) ? getFaultReport(actor, faultId).catch((error: unknown) => { reportFaultError("focused", error); return null; }) : Promise.resolve(null),
  ]);
  if (!result) return <LoadError messages={messages} href={`/maintenance-cards`} />;
  // Periodic service (2026-12-29) of the same vehicles; it fails on its own too.
  const services = await listVehicleServices(result.value.vehicles).catch((error: unknown) => { reportServiceError("page", error); return null; });
  return <TranslatedContent locale={locale}><CardsWorkspace locale={locale} messages={messages} data={result.value} faults={faults} focusedFault={focused} services={services} /></TranslatedContent>;
}

export async function CardDetailPage({ locale, messages, user, cardId }: Base & Readonly<{ cardId: string }>) {
  if (!allowed(user, "maintenance:manage")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportMaintenanceError("detailPage", error), async () => {
    const client = createSupabaseAdminClient();
    const [card, centers, faultTypes] = await Promise.all([loadCardDetail(actorOf(user), cardId), listCenterOptions(client), listFaultCategories()]);
    // Delays only for a card in scope (loadCardDetail returned it); they fail on their own.
    const delays = card ? await loadCardDelays(card.id).catch((error: unknown) => { reportDelayError("card", error); return null; }) : null;
    return { card, centers, faultTypes, delays, generatedAt: new Date().toISOString() };
  });
  if (!result) return <LoadError messages={messages} href={`/maintenance-cards/${cardId}`} />;
  const { card, centers, faultTypes, delays, generatedAt } = result.value;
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
    <TranslatedContent locale={locale}>
      <CardDetailView
        locale={locale}
        messages={messages}
        card={card}
        centers={centers}
        faultTypes={faultTypes}
        generatedAt={generatedAt}
        canUploadPhotos={allowed(user, "maintenance-photos:upload")}
        notice={(
          <CardDelayPanel
            key="delays"
            locale={locale}
            messages={messages}
            cardId={card.id}
            cardOpen={card.stage !== "closed"}
            dueAt={card.dueAt}
            data={delays}
            viewerId={user.id}
            can={{ requestExtension: true, decide: false, override: false, acknowledge: false, note: false }}
          />
        )}
        actions={canTransport ? (
          <AssignDriverButton
            key="transport"
            cardId={card.id}
            cardNumber={card.number}
            plate={card.plate}
            drivers={drivers}
            messages={messages}
            defaultPurpose={card.stage === "detected" || card.stage === "to_workshop" ? "toWorkshop" : "fromWorkshop"}
          />
        ) : undefined}
      />
    </TranslatedContent>
  );
}

export async function WorkshopsPage({ locale, messages, user }: Base) {
  if (!allowed(user, "workshops:manage")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportWorkshopError("page", error), () => loadWorkshops(actorOf(user)));
  if (!result) return <LoadError messages={messages} href={`/workshops`} />;
  return <TranslatedContent locale={locale}><WorkshopsWorkspace locale={locale} messages={messages} data={result.value} /></TranslatedContent>;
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
  return <TranslatedContent locale={locale}><WorkshopDetailView locale={locale} messages={messages} detail={detail} generatedAt={generatedAt} /></TranslatedContent>;
}

export async function MyTripsPage({ locale, messages, user, taskId }: Base & Readonly<{ taskId?: string }>) {
  if (!allowed(user, "trips:own")) return <Forbidden messages={messages} />;
  const scope = tripScopeOf(permissionsForRole(user.role), user.role);
  const result = await attempt((error) => reportTripsError("page", error), () => loadMyTrips(actorOf(user), undefined, scope, user.branchId));
  if (!result) return <LoadError messages={messages} href={`/trips`} />;
  // Road incidents on the traveler's own trips (reason entry), above the trips.
  const incidents = <RoadIncidentsSection locale={locale} messages={messages} />;
  // Driver: start with vehicle and odometer (from an assigned task or a branch vehicle), end with the arrival reading.
  if (scope === "driver") return <TranslatedContent locale={locale}><>{incidents}<DriverTrips locale={locale} messages={messages} data={result.value} initialTaskId={taskId ?? null} /></></TranslatedContent>;
  // Worker (scope "own"): the trip log from the Worker prototype.
  if (scope === "own") return <TranslatedContent locale={locale}><>{incidents}<WorkerTrips locale={locale} messages={messages} data={result.value} /></></TranslatedContent>;
  // Field work (location, trip, maintenance photos): only while a trip is open (user request 2026-12-13; it was on the Supervisor dashboard).
  const fieldPanel = result.value.activeTripId !== null && allowed(user, "tracking:report") ? await fieldOperationsPanel(locale, messages, user) : null;
  return <TranslatedContent locale={locale}><>{incidents}{fieldPanel}<MyTripsWorkspace locale={locale} messages={messages} data={result.value} canStart={allowed(user, "tracking:report")} /></></TranslatedContent>;
}

/** The field work panel: trip destinations, the active trip, and cards open for photos. Each part fails independently. */
async function fieldOperationsPanel(locale: Locale, messages: Messages, user: CurrentUser) {
  const [field, cards] = await Promise.all([
    loadSupervisorField(user.id).catch((error: unknown) => { reportTrackingError("field", error); return null; }),
    loadPhotoCards(user.id, user.role === "developer").catch((error: unknown) => { reportPhotoError("cards", error); return null; }),
  ]);
  return <section className="content-grid" aria-label={messages.fieldPanel.title}><FieldOperationsPanel locale={locale} messages={messages} field={field} cards={cards} /></section>;
}
