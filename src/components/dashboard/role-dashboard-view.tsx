import "server-only";
import { AppShell } from "@/components/layout/app-shell";
import { RoleDashboard } from "@/components/dashboard/role-dashboard";
import { FollowupDashboardPage } from "@/components/followup/pages";
import { FieldOperationsPanel } from "@/components/supervisor/field-operations-panel";
import { SupervisorDashboard } from "@/components/supervisor/supervisor-dashboard";
import { listCards, reportMaintenanceError } from "@/features/maintenance/server";
import { loadWorkshops, reportWorkshopError } from "@/features/workshops/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { WorkReportPanel } from "@/components/worker/work-report-panel";
import { loadPhotoCards, reportPhotoError } from "@/features/photos/server";
import { loadSupervisorField, reportTrackingError } from "@/features/tracking/server";
import { listOwnReports, listVehicleChoices, reportWorkError } from "@/features/work/server";
import { dashboardPermission, hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { getSupportPath } from "@/features/auth/routes";
import { ACTIVE_SUPPORT_STATUSES } from "@/features/support/model";
import { loadSupportWorkspace, reportSupportError, supportActorOf } from "@/features/support/server";
import { listRegistrationRequests } from "@/features/registration/server";
import { getMessages } from "@/i18n/dictionaries";
import { getLocalizedPath, type Locale } from "@/i18n/config";
import type { DashboardKey } from "@/lib/roles";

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
    const [cards, workshops, fieldPanel] = await Promise.all([
      hasPermission(user.role, "maintenance:manage")
        ? listCards(createSupabaseAdminClient(), actor).catch((error: unknown) => { reportMaintenanceError("dashboard", error); return null; })
        : Promise.resolve(null),
      hasPermission(user.role, "workshops:manage")
        ? loadWorkshops(actor).then((data) => data.workshops, (error: unknown) => { reportWorkshopError("dashboard", error); return null; })
        : Promise.resolve(null),
      hasPermission(user.role, "tracking:report") ? supervisorFieldPanel(locale, messages, user.id, user.role === "developer") : Promise.resolve(null),
    ]);
    return (
      <AppShell locale={locale} messages={messages} activeRole={role} activeSupervisorPage="dashboard" user={user}>
        <SupervisorDashboard locale={locale} messages={messages} cards={cards} workshops={workshops} generatedAt={new Date().toISOString()} fieldPanel={fieldPanel} />
      </AppShell>
    );
  }
  // Registration review (Admin, and Developer for support); listRegistrationRequests() re-checks the permission itself.
  const canReview = role === "admin" && hasPermission(user.role, "accounts:review");
  const pendingRequests = canReview ? await listRegistrationRequests() : null;
  // Admin dashboard "support requests" panel: live active tickets (support desk only).
  const supportTickets = role === "admin" && hasPermission(user.role, "support:manage")
    ? await loadSupportWorkspace(supportActorOf(user)).then(
      (data) => data.tickets.filter((ticket) => (ACTIVE_SUPPORT_STATUSES as readonly string[]).includes(ticket.status)),
      (error: unknown) => { reportSupportError("dashboard", error); return null; },
    )
    : null;
  const livePanel = role === "worker" && hasPermission(user.role, "work:submit")
      ? await workerReportPanel(locale, messages, user.id)
      : null;

  return (
    <AppShell locale={locale} messages={messages} activeRole={role} activeAdminPage={role === "admin" ? "dashboard" : undefined} user={user}>
      <RoleDashboard
        role={role}
        messages={messages}
        notificationsHref={canReview ? getLocalizedPath(locale, "notifications") : undefined}
        notificationCount={canReview && pendingRequests?.ok ? pendingRequests.requests.length : undefined}
        livePanel={livePanel}
        supportTickets={supportTickets}
        supportHref={role === "admin" && hasPermission(user.role, "support:use") ? getSupportPath(locale, user.role) : undefined}
      />
    </AppShell>
  );
}

/** Supervisor field work: trip destinations, the active trip, and cards open for photos. Each part fails independently. */
async function supervisorFieldPanel(locale: Parameters<typeof FieldOperationsPanel>[0]["locale"], messages: Awaited<ReturnType<typeof getMessages>>, userId: string, unrestricted: boolean) {
  const [field, cards] = await Promise.all([
    loadSupervisorField(userId).catch((error: unknown) => { reportTrackingError("field", error); return null; }),
    loadPhotoCards(userId, unrestricted).catch((error: unknown) => { reportPhotoError("cards", error); return null; }),
  ]);
  return <FieldOperationsPanel locale={locale} messages={messages} field={field} cards={cards} />;
}

/** Worker work reports: the submission form and the Worker's own reports. Each part fails independently. */
async function workerReportPanel(locale: Parameters<typeof WorkReportPanel>[0]["locale"], messages: Awaited<ReturnType<typeof getMessages>>, userId: string) {
  const [vehicles, reports] = await Promise.all([
    listVehicleChoices().catch((error: unknown) => { reportWorkError("vehicles", error); return null; }),
    listOwnReports(userId).catch((error: unknown) => { reportWorkError("own", error); return null; }),
  ]);
  return <WorkReportPanel locale={locale} messages={messages} vehicles={vehicles} reports={reports} generatedAt={new Date().toISOString()} />;
}
