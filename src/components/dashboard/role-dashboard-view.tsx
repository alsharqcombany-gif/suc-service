import { ApplicationsDashboardPage } from "@/components/applications/pages";
import "server-only";
import { AppShell } from "@/components/layout/app-shell";
import { AdminDashboard } from "@/components/dashboard/admin-dashboard";
import { FieldDashboard } from "@/components/dashboard/field-dashboard";
import { FollowupDashboardPage } from "@/components/followup/pages";
import { SupervisorDashboard } from "@/components/supervisor/supervisor-dashboard";
import { listCards, reportMaintenanceError } from "@/features/maintenance/server";
import { loadWorkshops, reportWorkshopError } from "@/features/workshops/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { WorkerDashboardContent } from "@/components/worker/worker-work-content";
import { DriverDashboard } from "@/components/driver/driver-dashboard";
import { loadDriverOverview } from "@/features/driver/server";
import { loadMyTrips, reportTripsError } from "@/features/trips/server";
import { tripScopeOf } from "@/features/trips/model";
import { ActiveTaskView } from "@/components/dashboard/active-task-view";
import { listOwnBranchChoice, listParticipantChoices, listTaskTypeOptions, listVehicleChoices, loadActiveReports, reportWorkError, workBranchIds } from "@/features/work/server";
import { MyAssignmentsPanel } from "@/components/assignments/assignments";
import { canAccept, countByStatus, type AssignedTask } from "@/features/assignments/model";
import { listMyAssignments, reportAssignmentError } from "@/features/assignments/server";
import { dashboardPermission, hasPermission } from "@/features/auth/permissions";
import { isLimitedToTask, requireUser, type CurrentUser } from "@/features/auth/session";
import { fieldPanels } from "@/features/field/dashboard";
import { loadAdminDashboard, reportMonitorError } from "@/features/monitor/server";
import { loadPageHeaderContext } from "@/features/header/server";
import { feedSummary } from "@/features/notifications/model";
import { loadFeedFor, reportNotificationError } from "@/features/notifications/server";
import { HoldRequestsCard } from "@/components/followup/hold-requests";
import { AppealsCard } from "@/components/admin/appeals-card";
import { listOpenAppeals, reportAppealError } from "@/features/appeals/server";
import { listHoldRequests, reportHoldError } from "@/features/work/holds-server";
import { loadTaskLock } from "@/features/availability/server";
import { getMessages } from "@/i18n/dictionaries";
import type { Messages } from "@/i18n/types";
import type { Locale } from "@/i18n/config";
import { isFieldRole, type DashboardKey } from "@/lib/roles";

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * A business role's dashboard. Rendered at `/` for the signed-in user's own
 * role (canonical) and at `/dashboards/{role}` for the Developer. Authorizes
 * on the server: users without the dashboard's permission are sent to their own.
 */
export async function RoleDashboardView({ locale, role, query, returnTo }: { locale: Locale; role: DashboardKey; query: SearchParams; returnTo: string }) {
  const user = await requireUser(locale, { permission: dashboardPermission(role), returnTo, duringTask: true });

  const messages = await getMessages(locale);

  // An active task is the only thing its Worker or Driver sees until it is completed (user request 2026-12-20).
  if ((user.role === "worker" || user.role === "driver") && (await isLimitedToTask(user))) return <ActiveTaskDashboard locale={locale} messages={messages} user={user} role={user.role} />;

  const single = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
  if (role === "followup") {
    return (
      <AppShell locale={locale} messages={messages} activeRole={role} activeFollowupPage="dashboard" user={user}>
        <FollowupDashboardPage locale={locale} messages={messages} user={user} branch={single(query.branch)} period={single(query.period)} />
      </AppShell>
    );
  }
  if (role === "applications") {
    return (
      <AppShell locale={locale} messages={messages} activeRole={role} activeApplicationsPage="dashboard" user={user}>
        <ApplicationsDashboardPage locale={locale} messages={messages} />
      </AppShell>
    );
  }
  if (role === "supervisor") {
    const actor = { id: user.id, unrestricted: user.role === "developer" };
    const [cards, workshops, assignments] = await Promise.all([
      hasPermission(user.role, "maintenance:manage")
        ? listCards(createSupabaseAdminClient(), actor).catch((error: unknown) => { reportMaintenanceError("dashboard", error); return null; })
        : Promise.resolve(null),
      hasPermission(user.role, "workshops:manage")
        ? loadWorkshops(actor).then((data) => data.workshops, (error: unknown) => { reportWorkshopError("dashboard", error); return null; })
        : Promise.resolve(null),
      myAssignments(user),
    ]);
    return (
      <AppShell locale={locale} messages={messages} activeRole={role} activeSupervisorPage="dashboard" user={user}>
        <SupervisorDashboard locale={locale} messages={messages} cards={cards} workshops={workshops} generatedAt={new Date().toISOString()}
          assignedPanel={assignments === undefined ? null : <MyAssignmentsPanel tasks={assignments} userId={user.id} locale={locale} messages={messages} />} />
      </AppShell>
    );
  }
  // Worker and Driver: the shared field shell; which dashboard body shows comes from the field config.
  if (isFieldRole(role)) {
    const panels = fieldPanels(role, user.role);
    const driverTrips = panels.includes("driver-trips");
    // The person's own status shows only on their profile, as a dot on the picture (user request 2026-12-22).
    const [assignments, overview] = await Promise.all([
      myAssignments(user),
      driverTrips
        ? loadDriverOverview({ id: user.id, unrestricted: user.role === "developer" }, user.branchId).catch((error: unknown) => { reportTripsError("driverDashboard", error); return null; })
        : Promise.resolve(null),
    ]);
    const assignedPanel = assignments === undefined ? null : (
      <MyAssignmentsPanel tasks={assignments} userId={user.id} locale={locale} messages={messages}
        tripStartPath={driverTrips ? "/trips?task=" : undefined} activeTripTaskId={overview?.summary.current?.assignedTaskId ?? null} />
    );
    return (
      <AppShell locale={locale} messages={messages} activeRole={role} activeFieldPage="dashboard" user={user}>
        {panels.includes("work-reports")
          // Worker: live task summary, today's tasks, assigned tasks, and the add-task dialog.
          ? <WorkerDashboardContent locale={locale} messages={messages} userId={user.id} role={user.role} branchId={user.branchId} assignments={assignments} />
          : driverTrips
            // Driver: trip summary, assigned tasks (Start trip), and ongoing trip.
            ? <DriverDashboard locale={locale} messages={messages} summary={overview?.summary ?? null} tripsData={overview?.data ?? null} assignedPanel={assignedPanel} assignmentCounts={assignments ? countByStatus(assignments) : null} />
            : <FieldDashboard role={role} messages={messages} livePanels={assignedPanel} />}
      </AppShell>
    );
  }

  // Admin. Live fleet/maintenance figures, the "open alerts" count, and the header's bell and
  // "Switch account" choices (shared with the other Admin pages); each fails independently.
  const [dashboardData, feed, header, holds, appeals] = await Promise.all([
    loadAdminDashboard({ branch: single(query.branch), period: single(query.period) }).catch((error: unknown) => { reportMonitorError("admin-dashboard", error); return null; }),
    user.role && hasPermission(user.role, "notifications:operational")
      ? loadFeedFor({ id: user.id, role: user.role, viewedBy: user.viewedBy }).then(
        (value) => feedSummary(value.items),
        (error: unknown) => { reportNotificationError("admin-dashboard", error); return null; },
      )
      : Promise.resolve(null),
    loadPageHeaderContext(user, locale),
    hasPermission(user.role, "work:hold-decide") ? listHoldRequests(user.id).catch((error: unknown) => { reportHoldError("admin-dashboard", error); return null; }) : Promise.resolve(undefined),
    // Appeals against a poor evaluation (2026-12-22): the Admin decides them.
    hasPermission(user.role, "appeals:decide") ? listOpenAppeals().catch((error: unknown) => { reportAppealError("admin-dashboard", error); return null; }) : Promise.resolve(undefined),
  ]);

  return (
    <AppShell locale={locale} messages={messages} activeRole={role} activeAdminPage="dashboard" user={user}>
      <AdminDashboard
        locale={locale}
        messages={messages}
        data={dashboardData}
        feed={feed}
        notificationsHref={header.notificationsHref}
        notificationCount={header.notificationCount}
        viewAs={header.viewAs}
        // The decisions waiting for the Admin: further holds, then appeals.
        holdRequests={<>
          {holds === undefined ? null : <HoldRequestsCard locale={locale} messages={messages} requests={holds} />}
          {appeals === undefined ? null : <AppealsCard locale={locale} messages={messages} appeals={appeals} />}
        </>}
      />
    </AppShell>
  );
}

/**
 * Tasks assigned to the signed-in person (إسناد مهمة): undefined when the
 * role cannot receive them (e.g. the Developer previewing), null when loading failed.
 */
async function myAssignments(user: { id: string; role: Parameters<typeof hasPermission>[0] }): Promise<AssignedTask[] | null | undefined> {
  if (!hasPermission(user.role, "tasks:assigned")) return undefined;
  return listMyAssignments(user.id).catch((error: unknown) => { reportAssignmentError("dashboard", error); return null; });
}

/** The task card alone: what is active (`loadTaskLock`), each part loaded only when it is. */
async function ActiveTaskDashboard({ locale, messages, user, role }: { locale: Locale; messages: Messages; user: CurrentUser; role: "worker" | "driver" }) {
  const lock = await loadTaskLock(user.id);
  const taskIds = new Set((lock ?? []).filter((active) => active.kind === "assigned").map((active) => active.id));
  const has = (kind: "work" | "trip") => Boolean(lock?.some((active) => active.kind === kind));
  const worker = role === "worker";
  const branchIds = worker ? await workBranchIds(role, user.branchId).catch((error: unknown) => { reportWorkError("branches", error); return []; }) : [];
  const choice = <T,>(source: string, load: () => Promise<T>): Promise<T | null> => (worker ? load().catch((error: unknown) => { reportWorkError(source, error); return null; }) : Promise.resolve(null));
  const [reports, assignments, trips, vehicles, participants, branches, taskTypes] = await Promise.all([
    has("work") ? loadActiveReports(user.id).catch((error: unknown) => { reportWorkError("activeTask", error); return null; }) : undefined,
    // Besides the active ones, a task the Admin gave a time: the Worker may accept it, which pauses their own.
    worker || taskIds.size > 0 ? myAssignments(user).then((tasks) => tasks?.filter((task) => taskIds.has(task.id) || (worker && task.durationMinutes !== null && canAccept(task, user.id))) ?? null) : undefined,
    // A Driver also starts the trip of an assigned task from its card.
    has("trip") || (role === "driver" && taskIds.size > 0)
      ? loadMyTrips({ id: user.id, unrestricted: false }, undefined, tripScopeOf(user.permissions, role), user.branchId, undefined, 0).catch((error: unknown) => { reportTripsError("activeTask", error); return null; })
      : undefined,
    // For the higher-priority task a paused one makes room for.
    choice("vehicles", () => listVehicleChoices(branchIds)),
    choice("participants", () => listParticipantChoices(user.id, branchIds)),
    choice("branches", () => listOwnBranchChoice(branchIds)),
    choice("types", () => listTaskTypeOptions(user.branchId)),
  ]);
  return (
    <AppShell locale={locale} messages={messages} activeRole={role} activeFieldPage="dashboard" user={user} taskOnly>
      <ActiveTaskView locale={locale} messages={messages} role={role} userId={user.id} reports={reports} assignments={assignments} trips={trips} choices={{ vehicles, participants, branches, taskTypes }} />
    </AppShell>
  );
}
