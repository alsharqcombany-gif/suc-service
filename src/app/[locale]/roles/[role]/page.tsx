import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { RoleDashboard } from "@/components/dashboard/role-dashboard";
import { dashboardPermission, hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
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

  return (
    <AppShell locale={localeParam} messages={messages} activeRole={roleParam} activeAdminPage={roleParam === "admin" ? "dashboard" : undefined} user={user}>
      <RoleDashboard
        role={roleParam}
        messages={messages}
        notificationsHref={canReview ? getLocalizedPath(localeParam, "notifications") : undefined}
        notificationCount={canReview && pendingRequests?.ok ? pendingRequests.requests.length : undefined}
      />
    </AppShell>
  );
}
