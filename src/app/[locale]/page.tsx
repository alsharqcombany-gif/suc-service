import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { RoleDashboard } from "@/components/dashboard/role-dashboard";
import { dashboardPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

export default async function HomePage({ params }: PageProps<"/[locale]">) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  // `/{locale}` is the Follow-up dashboard; other roles are redirected to their own.
  const user = await requireUser(localeParam, { permission: dashboardPermission("followup"), returnTo: `/${localeParam}` });

  const messages = await getMessages(localeParam);

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="followup" user={user}>
      <RoleDashboard role="followup" messages={messages} />
    </AppShell>
  );
}
