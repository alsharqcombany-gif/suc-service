import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/page-shell";
import { DeveloperOverview } from "@/components/developer/developer-workspace";
import { RoleDashboardView } from "@/components/dashboard/role-dashboard-view";
import { requireUser } from "@/features/auth/session";
import { requireDeveloper } from "@/features/developer/access";
import { loadPageHeaderContext } from "@/features/header/server";
import { recordHealthLater } from "@/features/developer/events-server";
import { loadDeveloperRecentActivity, loadSystemHealth } from "@/features/developer/server";
import { loadDeveloperWaiting } from "@/features/developer/waiting-server";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * `/` — the single entry point. Renders the signed-in user's own dashboard,
 * chosen on the server from the verified role (never from the URL): Admin,
 * Follow-up, Maintenance Supervisor, Worker, Driver, or the Developer console.
 */
export default async function HomePage({ params, searchParams }: PageProps<"/[locale]">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();

  // The task card of a Worker or Driver with an active task is here too (`duringTask`).
  // Unauthenticated → sign-in; no approved role → sign-in notice; incomplete profile → profile form.
  const user = await requireUser(locale, { returnTo: "/", duringTask: true });

  if (user.role === "developer") {
    const developer = await requireDeveloper(locale, "/");
    const messages = await getMessages(locale);
    const [activity, waiting, health, header] = await Promise.all([loadDeveloperRecentActivity(developer), loadDeveloperWaiting(developer), loadSystemHealth(), loadPageHeaderContext(developer, locale)]);
    recordHealthLater(health);
    return (
      <AppShell locale={locale} messages={messages} activeRole="developer" activeDeveloperPage="overview" user={developer}>
        <TranslatedContent locale={locale}>
          <DeveloperOverview locale={locale} messages={messages} activity={activity} waiting={waiting} health={health} viewAs={header.viewAs ?? null} />
        </TranslatedContent>
      </AppShell>
    );
  }

  return <RoleDashboardView locale={locale} role={user.role} query={await searchParams} returnTo="/" />;
}
