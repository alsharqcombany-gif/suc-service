import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { DeveloperUsers } from "@/components/developer/developer-workspace";
import { requireDeveloper } from "@/features/developer/access";
import { isDeveloperAccountRoleFilter, loadDeveloperAccounts } from "@/features/developer/server";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

export default async function DeveloperUsersPage({ params, searchParams }: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ page?: string | string[]; q?: string | string[]; role?: string | string[] }>;
}) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();
  const locale = localeParam;
  const user = await requireDeveloper(locale, `/users`);
  const messages = await getMessages(locale);
  const query = await searchParams;
  const pageValue = Array.isArray(query.page) ? query.page[0] : query.page;
  const requestedPage = pageValue && /^\d+$/.test(pageValue) ? Number(pageValue) : 1;
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const search = (first(query.q) ?? "").trim().slice(0, 100);
  const roleValue = first(query.role);
  const role = isDeveloperAccountRoleFilter(roleValue) ? roleValue : undefined;
  let result: Awaited<ReturnType<typeof loadDeveloperAccounts>> | null = null;
  try {
    result = await loadDeveloperAccounts(requestedPage, { query: search, role });
  } catch (error) {
    // Keep the page usable when the server-only Supabase Admin API is unavailable.
    console.error(JSON.stringify({ level: "error", source: "developer:users", message: error instanceof Error ? error.message.slice(0, 200) : "unknown" }));
  }
  return (
    <AppShell locale={locale} messages={messages} activeRole="developer" activeDeveloperPage="users" user={user}>
      <DeveloperUsers locale={locale} messages={messages} page={result?.page ?? 1} pages={result?.pages ?? null} accounts={result?.accounts ?? []} hasNext={result?.hasNext ?? false} totals={result?.totals ?? null} search={search} role={role ?? null} unavailable={!result} />
    </AppShell>
  );
}
