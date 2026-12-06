import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { DeveloperActivity } from "@/components/developer/developer-workspace";
import { requireDeveloper } from "@/features/developer/access";
import type { AuditPage } from "@/features/audit/store";
import { isAuditStoreMissing, isDeveloperActivityFilter, loadDeveloperActivity, loadDeveloperActorNames } from "@/features/developer/server";
import type { DeveloperActivityFilter } from "@/features/developer/server";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

export default async function DeveloperActivityPage({ params, searchParams }: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ page?: string | string[]; filter?: string | string[] }>;
}) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();
  const locale = localeParam;
  const user = await requireDeveloper(locale, `/${locale}/developer/activity`);
  const messages = await getMessages(locale);
  const query = await searchParams;
  const pageValue = Array.isArray(query.page) ? query.page[0] : query.page;
  const filterValue = Array.isArray(query.filter) ? query.filter[0] : query.filter;
  const page = pageValue && /^\d+$/.test(pageValue) ? Number(pageValue) : 1;
  const filter: DeveloperActivityFilter = isDeveloperActivityFilter(filterValue) ? filterValue : "all";
  let data: AuditPage | null = null;
  let actorNames: Record<string, string> = {};
  let unavailable = false;
  let notConfigured = false;
  try {
    data = await loadDeveloperActivity(user, { page, filter });
    actorNames = await loadDeveloperActorNames(data.items).catch(() => ({}));
  } catch (error) {
    unavailable = true;
    notConfigured = isAuditStoreMissing(error);
  }
  return (
    <AppShell locale={locale} messages={messages} activeRole="developer" activeDeveloperPage="activity" user={user}>
      <DeveloperActivity locale={locale} messages={messages} page={page} filter={filter} data={data} actorNames={actorNames} unavailable={unavailable} notConfigured={notConfigured} />
    </AppShell>
  );
}
