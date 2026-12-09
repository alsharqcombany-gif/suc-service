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
import { MyAssignmentsPanel } from "@/components/assignments/assignments";
import { listMyAssignments, reportAssignmentError } from "@/features/assignments/server";
import type { AssignedTask } from "@/features/assignments/model";
import { loadPhotoCards, reportPhotoError } from "@/features/photos/server";
import { loadSupervisorField, reportTrackingError } from "@/features/tracking/server";
import { dashboardPermission, hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { fieldPanels } from "@/features/field/dashboard";
import { getSupportPath } from "@/features/auth/routes";
import { ACTIVE_SUPPORT_STATUSES } from "@/features/support/model";
import { loadSupportWorkspace, reportSupportError, supportActorOf } from "@/features/support/server";
import { listRegistrationRequests } from "@/features/registration/server";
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

  if (role === "followup") {
    const single = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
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
    const assignments = await myAssignments(user);
    const assignedPanel = assignments === undefined ? null : <MyAssignmentsPanel tasks={assignments} userId={user.id} locale={locale} messages={messages} className="span-all" />;
    return (
      <AppShell locale={locale} messages={messages} activeRole={role} activeFieldPage="dashboard" user={user}>
        {panels.includes("work-reports")
          // Worker: live task summary, today's tasks, assigned tasks, and the add-task dialog.
          ? <WorkerDashboardContent locale={locale} messages={messages} userId={user.id} branchId={user.branchId} assignments={assignments} />
          // Driver: tasks assigned from the branch page above the summary panels.
          : <FieldDashboard role={role} messages={messages} livePanels={assignedPanel} />}
      </AppShell>
    );
  }

  // Admin. Registration review (Admin, and Developer for support); listRegistrationRequests() re-checks the permission itself.
  const canReview = hasPermission(user.role, "accounts:review");
  const pendingRequests = canReview ? await listRegistrationRequests() : null;
  // Admin dashboard "support requests" panel: live active tickets. The support desk
  // (Developer) sees every ticket; Admin, since 2026-12-09, only its own.
  const supportTickets = hasPermission(user.role, "support:use")
    ? await loadSupportWorkspace(supportActorOf(user)).then(
      (data) => data.tickets.filter((ticket) => (ACTIVE_SUPPORT_STATUSES as readonly string[]).includes(ticket.status)),
      (error: unknown) => { reportSupportError("dashboard", error); return null; },
    )
    : null;

  return (
    <AppShell locale={locale} messages={messages} activeRole={role} activeAdminPage="dashboard" user={user}>
      <AdminDashboard
        messages={messages}
        notificationsHref={canReview ? getLocalizedPath(locale, "notifications") : undefined}
        notificationCount={canReview && pendingRequests?.ok ? pendingRequests.requests.length : undefined}
        supportTickets={supportTickets}
        supportHref={hasPermission(user.role, "support:use") ? getSupportPath(locale, user.role) : undefined}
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
