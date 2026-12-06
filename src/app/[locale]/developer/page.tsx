import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { DeveloperOverview } from "@/components/developer/developer-workspace";
import { requireDeveloper } from "@/features/developer/access";
import { loadDeveloperSystemSummary } from "@/features/developer/server";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

export default async function DeveloperDashboard({ params }: PageProps<"/[locale]/developer">) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();
  const locale = localeParam;
  const user = await requireDeveloper(locale, `/${locale}/developer`);
  const messages = await getMessages(locale);
  const summary = await loadDeveloperSystemSummary(user, messages.navigation.roles);
  return (
    <AppShell locale={locale} messages={messages} activeRole="developer" activeDeveloperPage="overview" user={user}>
      <DeveloperOverview locale={locale} messages={messages} summary={summary} />
    </AppShell>
  );
}
