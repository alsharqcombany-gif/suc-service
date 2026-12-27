import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/page-shell";
import { DeveloperActivity } from "@/components/developer/developer-workspace";
import { requireDeveloper } from "@/features/developer/access";
import type { AuditPage } from "@/features/audit/store";
import { isAuditStoreMissing, isDeveloperActivityFilter, loadDeveloperActivity, loadDeveloperActorNames } from "@/features/developer/server";
import { isSystemRoleKey, type SystemRoleKey } from "@/lib/roles";
import type { DeveloperActivityFilter } from "@/features/developer/server";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

export default async function DeveloperActivityPage({ params, searchParams }: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ page?: string | string[]; filter?: string | string[]; role?: string | string[] }>;
}) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();
  const locale = localeParam;
  const user = await requireDeveloper(locale, `/activity`);
  const messages = await getMessages(locale);
  const query = await searchParams;
  const pageValue = Array.isArray(query.page) ? query.page[0] : query.page;
  const filterValue = Array.isArray(query.filter) ? query.filter[0] : query.filter;
  const page = pageValue && /^\d+$/.test(pageValue) ? Number(pageValue) : 1;
  const filter: DeveloperActivityFilter = isDeveloperActivityFilter(filterValue) ? filterValue : "all";
  const roleValue = Array.isArray(query.role) ? query.role[0] : query.role;
  const role: SystemRoleKey | null = roleValue && isSystemRoleKey(roleValue) ? roleValue : null;
  let data: AuditPage | null = null;
  let actorNames: Record<string, string> = {};
  let unavailable = false;
  let notConfigured = false;
  try {
    data = await loadDeveloperActivity(user, { page, filter, role: role ?? undefined });
    actorNames = await loadDeveloperActorNames(data.items).catch(() => ({}));
  } catch (error) {
    unavailable = true;
    notConfigured = isAuditStoreMissing(error);
  }
  return (
    <AppShell locale={locale} messages={messages} activeRole="developer" activeDeveloperPage="activity" user={user}>
      <TranslatedContent locale={localeParam}>
        <DeveloperActivity locale={locale} messages={messages} page={page} filter={filter} role={role} data={data} actorNames={actorNames} unavailable={unavailable} notConfigured={notConfigured} />
      </TranslatedContent>
    </AppShell>
  );
}
