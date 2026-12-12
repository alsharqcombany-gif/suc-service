import "server-only";
import { AppShell } from "@/components/layout/app-shell";
import { AdminDashboard } from "@/components/dashboard/admin-dashboard";
import { FieldDashboard } from "@/components/dashboard/field-dashboard";
import { FollowupDashboardPage } from "@/components/followup/pages";
import { FieldOperationsPanel } from "@/components/supervisor/field-operations-panel";
import { SupervisorDashboard } from "@/components/supervisor/supervisor-dashboard";
import { listCards, reportMaintenanceError } from "@/features/maintenance/server";
import { loadWorkshops, reportWorkshopError } from "@/features/workshops/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { WorkerDashboardContent } from "@/components/worker/worker-work-content";
import { DriverDashboard } from "@/components/driver/driver-dashboard";
import { loadDriverOverview } from "@/features/driver/server";
import { reportTripsError } from "@/features/trips/server";
import { MyAssignmentsPanel } from "@/components/assignments/assignments";
import { countByStatus, type AssignedTask } from "@/features/assignments/model";
import { listMyAssignments, reportAssignmentError } from "@/features/assignments/server";
import { loadPhotoCards, reportPhotoError } from "@/features/photos/server";
import { loadSupervisorField, reportTrackingError } from "@/features/tracking/server";
import { dashboardPermission, hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { fieldPanels } from "@/features/field/dashboard";
import { listRegistrationRequests } from "@/features/registration/server";
import { loadAdminDashboard, reportMonitorError } from "@/features/monitor/server";
import { loadViewAsOptions, reportViewAsError } from "@/features/view-as/server";
import { feedSummary } from "@/features/notifications/model";
import { loadFeedFor, reportNotificationError } from "@/features/notifications/server";
import { getMessages } from "@/i18n/dictionaries";
import { getLocalizedPath, type Locale } from "@/i18n/config";
import { isFieldRole, type DashboardKey } from "@/lib/roles";

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * A business role's dashboard. Rendered at `/` for the signed-in user's own
 * role (canonical) and at `/dashboards/{role}` for the Developer. Authorizes
 * on the server: users without the dashboard's permission are sent to their own.
 */
export async function RoleDashboardView({ locale, role, query, returnTo }: { locale: Locale; role: DashboardKey; query: SearchParams; returnTo: string }) {
  const user = await requireUser(locale, { permission: dashboardPermission(role), returnTo });

  const messages = await getMessages(locale);

  const single = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
  if (role === "followup") {
    return (
      <AppShell locale={locale} messages={messages} activeRole={role} activeFollowupPage="dashboard" user={user}>
        <FollowupDashboardPage locale={locale} messages={messages} user={user} branch={single(query.branch)} period={single(query.period)} />
      </AppShell>
    );
  }
  if (role === "supervisor") {
    const actor = { id: user.id, unrestricted: user.role === "developer" };
    const [cards, workshops, fieldPanel, assignments] = await Promise.all([
      hasPermission(user.role, "maintenance:manage")
        ? listCards(createSupabaseAdminClient(), actor).catch((error: unknown) => { reportMaintenanceError("dashboard", error); return null; })
        : Promise.resolve(null),
      hasPermission(user.role, "workshops:manage")
        ? loadWorkshops(actor).then((data) => data.workshops, (error: unknown) => { reportWorkshopError("dashboard", error); return null; })
        : Promise.resolve(null),
      hasPermission(user.role, "tracking:report") ? supervisorFieldPanel(locale, messages, user.id, user.role === "developer") : Promise.resolve(null),
      myAssignments(user),
    ]);
    return (
      <AppShell locale={locale} messages={messages} activeRole={role} activeSupervisorPage="dashboard" user={user}>
        <SupervisorDashboard locale={locale} messages={messages} cards={cards} workshops={workshops} generatedAt={new Date().toISOString()} fieldPanel={fieldPanel}
          assignedPanel={assignments === undefined ? null : <MyAssignmentsPanel tasks={assignments} userId={user.id} locale={locale} messages={messages} />} />
      </AppShell>
    );
  }
  // Worker and Driver: the shared field shell; which dashboard body shows comes from the field config.
  if (isFieldRole(role)) {
    const panels = fieldPanels(role, user.role);
    const driverTrips = panels.includes("driver-trips");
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
          ? <WorkerDashboardContent locale={locale} messages={messages} userId={user.id} branchId={user.branchId} assignments={assignments} />
          : driverTrips
            // Driver: trip summary, assigned tasks (Start trip), and ongoing trip.
            ? <DriverDashboard locale={locale} messages={messages} summary={overview?.summary ?? null} tripsData={overview?.data ?? null} assignedPanel={assignedPanel} assignmentCounts={assignments ? countByStatus(assignments) : null} />
            : <FieldDashboard role={role} messages={messages} livePanels={assignedPanel} />}
      </AppShell>
    );
  }

  // Admin. Registration review (Admin, and Developer for support); listRegistrationRequests() re-checks the permission itself.
  const canReview = hasPermission(user.role, "accounts:review");
  const pendingRequests = canReview ? await listRegistrationRequests() : null;

  // Live fleet/maintenance figures and the "open alerts" count; each fails independently (the card shows a dash).
  const [dashboardData, feed, viewAs] = await Promise.all([
    loadAdminDashboard({ branch: single(query.branch), period: single(query.period) }).catch((error: unknown) => { reportMonitorError("admin-dashboard", error); return null; }),
    user.role && hasPermission(user.role, "notifications:operational")
      ? loadFeedFor({ id: user.id, role: user.role }).then(
        (value) => feedSummary(value.items),
        (error: unknown) => { reportNotificationError("admin-dashboard", error); return null; },
      )
      : Promise.resolve(null),
    // "Switch account" (view only) for Admin and Developer; the action re-checks on start.
    user.role && hasPermission(user.role, "accounts:view-as")
      ? loadViewAsOptions().catch((error: unknown) => { reportViewAsError("options", error); return null; })
      : Promise.resolve(undefined),
  ]);

  return (
    <AppShell locale={locale} messages={messages} activeRole={role} activeAdminPage="dashboard" user={user}>
      <AdminDashboard
        locale={locale}
        messages={messages}
        data={dashboardData}
        feed={feed}
        notificationsHref={canReview ? getLocalizedPath(locale, "notifications") : undefined}
        notificationCount={canReview && pendingRequests?.ok ? pendingRequests.requests.length : undefined}
        viewAs={viewAs}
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

/** Supervisor field work: trip destinations, the active trip, and cards open for photos. Each part fails independently. */
async function supervisorFieldPanel(locale: Parameters<typeof FieldOperationsPanel>[0]["locale"], messages: Awaited<ReturnType<typeof getMessages>>, userId: string, unrestricted: boolean) {
  const [field, cards] = await Promise.all([
    loadSupervisorField(userId).catch((error: unknown) => { reportTrackingError("field", error); return null; }),
    loadPhotoCards(userId, unrestricted).catch((error: unknown) => { reportPhotoError("cards", error); return null; }),
  ]);
  return <FieldOperationsPanel locale={locale} messages={messages} field={field} cards={cards} />;
}
