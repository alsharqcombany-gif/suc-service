import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { RoleDashboard } from "@/components/dashboard/role-dashboard";
import { FieldOperationsPanel } from "@/components/supervisor/field-operations-panel";
import { loadPhotoCards, reportPhotoError } from "@/features/photos/server";
import { loadSupervisorField, reportTrackingError } from "@/features/tracking/server";
import { dashboardPermission, hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { getSupportPath } from "@/features/auth/routes";
import { ACTIVE_SUPPORT_STATUSES } from "@/features/support/model";
import { loadSupportWorkspace, reportSupportError, supportActorOf } from "@/features/support/server";
import { listRegistrationRequests } from "@/features/registration/server";
import { getMessages } from "@/i18n/dictionaries";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { isDashboardKey } from "@/lib/roles";

export default async function RoleDashboardPage({
  params,
}: {
  params: Promise<{ locale: string; role: string }>;
}) {
  const { locale: localeParam, role: roleParam } = await params;
  if (!isLocale(localeParam) || !isDashboardKey(roleParam)) notFound();

  // Server-side check: users without this dashboard's permission are redirected to their own.
  const user = await requireUser(localeParam, {
    permission: dashboardPermission(roleParam),
    returnTo: `/${localeParam}/roles/${roleParam}`,
  });

  const messages = await getMessages(localeParam);
  // Registration review (Admin, and Developer for support); listRegistrationRequests() re-checks the permission itself.
  const canReview = roleParam === "admin" && hasPermission(user.role, "accounts:review");
  const pendingRequests = canReview ? await listRegistrationRequests() : null;
  // Admin dashboard "support requests" panel: live active tickets (support desk only).
  const supportTickets = roleParam === "admin" && hasPermission(user.role, "support:manage")
    ? await loadSupportWorkspace(supportActorOf(user)).then(
      (data) => data.tickets.filter((ticket) => (ACTIVE_SUPPORT_STATUSES as readonly string[]).includes(ticket.status)),
      (error: unknown) => { reportSupportError("dashboard", error); return null; },
    )
    : null;
  const livePanel = roleParam === "supervisor" && hasPermission(user.role, "tracking:report")
    ? await supervisorFieldPanel(localeParam, messages, user.id, user.role === "developer")
    : null;

  return (
    <AppShell locale={localeParam} messages={messages} activeRole={roleParam} activeAdminPage={roleParam === "admin" ? "dashboard" : undefined} user={user}>
      <RoleDashboard
        role={roleParam}
        messages={messages}
        notificationsHref={canReview ? getLocalizedPath(localeParam, "notifications") : undefined}
        notificationCount={canReview && pendingRequests?.ok ? pendingRequests.requests.length : undefined}
        livePanel={livePanel}
        supportTickets={supportTickets}
        supportHref={roleParam === "admin" && hasPermission(user.role, "support:use") ? getSupportPath(localeParam, user.role) : undefined}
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
