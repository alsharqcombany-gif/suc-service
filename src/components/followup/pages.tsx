import "server-only";
import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { CardDetailView, CardStatusSummary } from "@/components/fleet/card-detail";
import { WorkshopDetailView } from "@/components/fleet/workshop-detail";
import { WorkshopsWorkspace } from "@/components/fleet/workshops-workspace";
import type { FleetView } from "@/components/fleet/view";
import { hasPermission, travelerRolesFor, type Permission } from "@/features/auth/permissions";
import type { CurrentUser } from "@/features/auth/session";
import { loadActivityPage, loadFollowupDashboard, loadFollowupQueue, loadMonitorCard, loadMonitorWorkshop, loadMonitorWorkshops, loadVehicleDetail, loadVehiclesWorkspace, reportMonitorError, type Viewer } from "@/features/monitor/server";
import { ACTIVITY_PAGE_SIZE, parsePeriod } from "@/features/monitor/dashboard";
import { isUuid } from "@/features/maintenance/model";
import { loadFeedFor, reportNotificationError } from "@/features/notifications/server";
import { feedSummary } from "@/features/notifications/model";
import { FollowupDashboard, type FeedSummary } from "./followup-dashboard";
import { listSaved, reportSavedError } from "@/features/saved/server";
import { creditedWorkerIds, listWorkers, loadWorkerReports, reportWorkError } from "@/features/work/server";
import { loadFollowupInputs } from "@/features/excellence/evaluation-server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { RequestUpdate } from "./request-update";
import { CardDelayPanel } from "@/components/delays/card-delay-panel";
import { hearsDelay } from "@/features/delays/model";
import { SaveToggle } from "./save-toggle";
import { SavedWorkspace, type SavedVariant } from "./saved-workspace";
import { VehicleDetailView } from "./vehicle-detail";
import { VehiclesWorkspace } from "./vehicles-workspace";
import { WorkerDirectory, WorkerJobs } from "./worker-review";
import { HoldRequestsCard } from "./hold-requests";
import { listHoldRequests, reportHoldError } from "@/features/work/holds-server";
import { BackIcon } from "@/components/fleet/modal-icons";
import { Card } from "@/components/layout/card";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Server entry points for the Follow-up pages (user decisions 2026-12-07):
 * read-only fleet monitoring of every branch, bookmarks, and worker work
 * review. Each checks its own permission (the route already checked
 * `dashboard:followup`), loads on the server, and shows a retry link when
 * loading fails.
 */

type Base = Readonly<{ locale: Locale; messages: Messages; user: CurrentUser }>;

function viewerOf(user: CurrentUser): Viewer {
  return { id: user.id, showMoney: hasPermission(user.role, "reports:financial"), travelers: travelerRolesFor(user.role), role: user.role };
}

function fleetViewOf(user: CurrentUser): FleetView {
  return { section: "followup", readOnly: true, showMoney: hasPermission(user.role, "reports:financial") };
}

function allowed(user: CurrentUser, permission: Permission): boolean {
  return hasPermission(user.role, permission);
}

function Message({ title, description, action, alert = false }: Readonly<{ title: string; description?: string; action?: ReactNode; alert?: boolean }>) {
  return (
    <Card as="article" span><div className="empty-state centered" role={alert ? "alert" : "status"}>
        <strong>{title}</strong>
        {description ? <p>{description}</p> : null}
        {action}
      </div></Card>
  );
}

function LoadError({ messages, href }: Readonly<{ messages: Messages; href: string }>) {
  return <Message alert title={messages.fleet.common.loadError} action={<Link className="btn" href={href}>{messages.fleet.common.retry}</Link>} />;
}

function Forbidden({ messages }: Readonly<{ messages: Messages }>) {
  return <Message title={messages.fleet.cardErrors.forbidden} />;
}

export function FollowupLoading({ messages }: Readonly<{ messages: Messages }>) {
  return (
    <Card as="article" span aria-busy="true"><div className="empty-state centered" role="status"><strong>{messages.fleet.common.loading}</strong></div></Card>
  );
}

async function attempt<T>(report: (error: unknown) => void, load: () => Promise<T>): Promise<{ value: T } | null> {
  try {
    return { value: await load() };
  } catch (error) {
    report(error);
    return null;
  }
}

/**
 * The Follow-up dashboard: live fleet figures (every branch, no costs), the
 * late cards awaiting Follow-up ("Support requests"), and the viewer's unread
 * operational notifications. The queue and the notification count fail
 * independently of the fleet data.
 */
export async function FollowupDashboardPage({ locale, messages, user, branch, period }: Base & Readonly<{ branch: string | undefined; period: string | undefined }>) {
  if (!allowed(user, "fleet:view")) return <Forbidden messages={messages} />;
  const role = user.role;
  const canNotify = role !== null && allowed(user, "notifications:operational");
  // The activity card's first page only (2026-12-17); "Load more" and other filters read the rest on demand.
  const activityFilter = { branchId: isUuid(branch) ? branch.toLowerCase() : "", period: parsePeriod(period) };
  const [result, feed, activity, holds] = await Promise.all([
    attempt((error) => reportMonitorError("dashboard", error), () => loadFollowupDashboard(viewerOf(user))),
    canNotify && role !== null
      ? loadFeedFor({ id: user.id, role, viewedBy: user.viewedBy }).then(
        (value): FeedSummary => feedSummary(value.items),
        (error: unknown) => { reportNotificationError("dashboard", error); return null; },
      )
      : Promise.resolve(null),
    loadActivityPage(activityFilter, travelerRolesFor(role), ACTIVITY_PAGE_SIZE).catch((error: unknown) => { reportMonitorError("events", error); return null; }),
    allowed(user, "work:hold-decide") ? listHoldRequests(user.id).catch((error: unknown) => { reportHoldError("dashboard", error); return null; }) : Promise.resolve(undefined),
  ]);
  if (!result) return <LoadError messages={messages} href={"/"} />;
  // "Support requests": the late cards Follow-up must act on; fails on its own (the card shows an error).
  const queue = await loadFollowupQueue(viewerOf(user)).catch((error: unknown) => { reportMonitorError("followup-queue", error); return null; });
  return (
    <TranslatedContent locale={locale}>
      <FollowupDashboard
        locale={locale}
        messages={messages}
        data={result.value}
        queue={queue}
        activity={activity}
        activityFilter={activityFilter}
        decisions={{ viewerId: user.id, canDecide: allowed(user, "maintenance:extension-decide") }}
        feed={feed}
        holdRequests={holds === undefined ? null : <HoldRequestsCard locale={locale} messages={messages} requests={holds} />}
        initialBranch={branch ?? ""}
        initialPeriod={parsePeriod(period)}
        links={{
          vehicles: `/vehicles`,
          cards: `/vehicles?view=cards`,
          centers: `/maintenance-centers`,
          trips: allowed(user, "tracking:manage") ? `/trips` : undefined,
          notifications: canNotify ? `/notifications` : undefined,
        }}
      />
    </TranslatedContent>
  );
}

export async function VehiclesPage({ locale, messages, user, view }: Base & Readonly<{ view: string | undefined }>) {
  if (!allowed(user, "fleet:view")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportMonitorError("vehicles", error), () => loadVehiclesWorkspace(viewerOf(user)));
  if (!result) return <LoadError messages={messages} href={`/vehicles`} />;
  return <TranslatedContent locale={locale}><VehiclesWorkspace locale={locale} messages={messages} data={result.value} initialTab={view === "cards" ? "cards" : "vehicles"} /></TranslatedContent>;
}

export async function VehicleDetailPage({ locale, messages, user, vehicleId }: Base & Readonly<{ vehicleId: string }>) {
  if (!allowed(user, "fleet:view")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportMonitorError("vehicle", error), () => loadVehicleDetail(viewerOf(user), vehicleId));
  if (!result) return <LoadError messages={messages} href={`/vehicles/${vehicleId}`} />;
  const copy = messages.monitor.vehicleDetail;
  if (!result.value) {
    return <Message title={copy.notFoundTitle} description={copy.notFoundDescription} action={<Link className="btn" href={`/vehicles`}><BackIcon />{copy.back}</Link>} />;
  }
  return <TranslatedContent locale={locale}><VehicleDetailView locale={locale} messages={messages} detail={result.value} showMoney={viewerOf(user).showMoney} /></TranslatedContent>;
}

/**
 * One maintenance card, read-only. Follow-up (`fleet:view`); since 2026-12-17 also the Admin (`branches:manage`),
 * who already reads every card on the branch vehicle pages, so notifications and dashboard items open the exact card.
 */
export async function MonitorCardPage({ locale, messages, user, cardId }: Base & Readonly<{ cardId: string }>) {
  const fleet = allowed(user, "fleet:view");
  if (!fleet && !allowed(user, "branches:manage")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportMonitorError("card", error), () => loadMonitorCard(viewerOf(user), cardId));
  if (!result) return <LoadError messages={messages} href={`/cards/${cardId}`} />;
  if (!result.value) {
    return (
      <Message
        title={messages.fleet.detail.notFoundTitle}
        description={messages.fleet.detail.notFoundDescription}
        action={<Link className="btn" href={fleet ? `/vehicles?view=cards` : `/`}><BackIcon />{messages.fleet.detail.back}</Link>}
      />
    );
  }
  const { card, saved, centers, generatedAt, delays } = result.value;
  // Acknowledge and notes need the reader to hear the delay at its level (Follow-up from level 2); the server checks again.
  const hears = delays?.open ? hearsDelay(user.id, user.role, delays.open) : false;
  return (
    <TranslatedContent locale={locale}>
      <CardDetailView
        locale={locale}
        messages={messages}
        card={card}
        centers={centers}
        generatedAt={generatedAt}
        canUploadPhotos={false}
        view={fleet ? fleetViewOf(user) : { ...fleetViewOf(user), section: "admin" }}
        actions={allowed(user, "saved:use") ? <SaveToggle key="saved" kind="maintenance_card" id={card.id} initial={saved} messages={messages} /> : null}
        // The status and the delay are one card (user request 2026-12-17); the extension requests sit beside it.
        statusInNotice
        notice={(
          <Fragment key="notice">
            <CardDelayPanel
              separateExtensions
              lead={{
                title: messages.fleet.detail.statusTitle,
                content: (
                  <CardStatusSummary
                    locale={locale}
                    messages={messages}
                    card={card}
                    generatedAt={generatedAt}
                    action={allowed(user, "maintenance:request-update") ? <RequestUpdate locale={locale} messages={messages} cardId={card.id} stage={card.stage} /> : null}
                  />
                ),
              }}
              locale={locale}
              messages={messages}
              cardId={card.id}
              cardOpen={card.stage !== "closed"}
              dueAt={card.dueAt}
              data={delays}
              viewerId={user.id}
              can={{
                requestExtension: false,
                decide: allowed(user, "maintenance:extension-decide"),
                override: allowed(user, "maintenance:extension-override"),
                acknowledge: hears && allowed(user, "notifications:operational"),
                note: hears,
              }}
            />
          </Fragment>
        )}
      />
    </TranslatedContent>
  );
}

export async function CentersPage({ locale, messages, user }: Base) {
  if (!allowed(user, "fleet:view")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportMonitorError("centers", error), () => loadMonitorWorkshops(viewerOf(user)));
  if (!result) return <LoadError messages={messages} href={`/maintenance-centers`} />;
  return (
    <TranslatedContent locale={locale}>
      <WorkshopsWorkspace
        locale={locale}
        messages={messages}
        data={result.value}
        view={fleetViewOf(user)}
        title={messages.navigation.followupPages["maintenance-centers"]}
      />
    </TranslatedContent>
  );
}

export async function CenterDetailPage({ locale, messages, user, centerId }: Base & Readonly<{ centerId: string }>) {
  if (!allowed(user, "fleet:view")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportMonitorError("center", error), async () => ({ detail: await loadMonitorWorkshop(viewerOf(user), centerId), generatedAt: new Date().toISOString() }));
  if (!result) return <LoadError messages={messages} href={`/maintenance-centers/${centerId}`} />;
  const { detail, generatedAt } = result.value;
  if (!detail) {
    return (
      <Message
        title={messages.fleet.workshopDetail.notFoundTitle}
        description={messages.fleet.workshopDetail.notFoundDescription}
        action={<Link className="btn" href={`/maintenance-centers`}><BackIcon />{messages.fleet.workshopDetail.back}</Link>}
      />
    );
  }
  return <TranslatedContent locale={locale}><WorkshopDetailView locale={locale} messages={messages} detail={detail} generatedAt={generatedAt} view={fleetViewOf(user)} /></TranslatedContent>;
}

export async function SavedPage({ locale, messages, user, variant = "followup" }: Base & Readonly<{ variant?: SavedVariant }>) {
  if (!allowed(user, "saved:use")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportSavedError("page", error), () => listSaved(user.id));
  if (!result) return <LoadError messages={messages} href={`/saved`} />;
  return <TranslatedContent locale={locale}><SavedWorkspace locale={locale} messages={messages} entries={result.value} generatedAt={new Date().toISOString()} variant={variant} /></TranslatedContent>;
}

export async function WorkerReviewPage({ locale, messages, user }: Base) {
  if (!allowed(user, "work:review")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportWorkError("directory", error), () => listWorkers());
  if (!result) return <LoadError messages={messages} href={`/worker-evaluation`} />;
  return <TranslatedContent locale={locale}><WorkerDirectory locale={locale} messages={messages} workers={result.value} /></TranslatedContent>;
}

export async function WorkerJobsPage({ locale, messages, user, workerId }: Base & Readonly<{ workerId: string }>) {
  if (!allowed(user, "work:review")) return <Forbidden messages={messages} />;
  const result = await attempt((error) => reportWorkError("jobs", error), () => loadWorkerReports(workerId));
  if (!result) return <LoadError messages={messages} href={`/worker-evaluation/${workerId}`} />;
  const copy = messages.monitor.review;
  if (!result.value) {
    return <Message title={copy.notFoundTitle} action={<Link className="btn" href={`/worker-evaluation`}>{copy.back}</Link>} />;
  }
  // What Follow-up must give each task awaiting review (points, stars, both or neither), from the evaluations covering its Workers.
  const pendingIds = result.value.reports.filter((report) => report.status === "pending").map((report) => report.id);
  const inputs = await attempt((error) => reportWorkError("jobs", error), async () => Object.fromEntries(await loadFollowupInputs(await creditedWorkerIds(pendingIds))));
  if (!inputs) return <LoadError messages={messages} href={`/worker-evaluation/${workerId}`} />;
  return <TranslatedContent locale={locale}><WorkerJobs locale={locale} messages={messages} data={result.value} inputs={inputs.value} generatedAt={new Date().toISOString()} /></TranslatedContent>;
}
