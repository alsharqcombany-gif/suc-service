import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { DeveloperUsers } from "@/components/developer/developer-workspace";
import { requireDeveloper } from "@/features/developer/access";
import { loadDeveloperAccounts } from "@/features/developer/server";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

export default async function DeveloperUsersPage({ params, searchParams }: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();
  const locale = localeParam;
  const user = await requireDeveloper(locale, `/${locale}/developer/users`);
  const messages = await getMessages(locale);
  const query = await searchParams;
  const pageValue = Array.isArray(query.page) ? query.page[0] : query.page;
  const requestedPage = pageValue && /^\d+$/.test(pageValue) ? Number(pageValue) : 1;
  let result: Awaited<ReturnType<typeof loadDeveloperAccounts>> | null = null;
  try {
    result = await loadDeveloperAccounts(requestedPage);
  } catch {
    // Keep the page usable when the server-only Supabase Admin API is unavailable.
  }
  return (
    <AppShell locale={locale} messages={messages} activeRole="developer" activeDeveloperPage="users" user={user}>
      <DeveloperUsers locale={locale} messages={messages} page={result?.page ?? 1} accounts={result?.accounts ?? []} hasNext={result?.hasNext ?? false} unavailable={!result} />
    </AppShell>
  );
}
