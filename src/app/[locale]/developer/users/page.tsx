import { notFound } from "next/navigation";
import { AccountRequestsPanel } from "@/components/admin/account-requests-panel";
import { RecoveryRequests } from "@/components/admin/recovery-requests";
import { AppShell } from "@/components/layout/page-shell";
import { Card } from "@/components/layout/card";
import { DeveloperUsers } from "@/components/developer/developer-workspace";
import { listRecoveryRequests } from "@/features/auth/recovery-server";
import { requireDeveloper } from "@/features/developer/access";
import { isDeveloperAccountRoleFilter, loadDeveloperAccounts } from "@/features/developer/server";
import { listRegistrationRequests } from "@/features/registration/server";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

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
  const [result, recoveryRequests, registrations] = await Promise.all([
    loadDeveloperAccounts(requestedPage, { query: search, role }).catch((error: unknown) => {
      // Keep the page usable when the server-only Supabase Admin API is unavailable.
      console.error(JSON.stringify({ level: "error", source: "developer:users", message: error instanceof Error ? error.message.slice(0, 200) : "unknown" }));
      return null;
    }),
    listRecoveryRequests().catch(() => null),
    listRegistrationRequests(),
  ]);
  return (
    <AppShell locale={locale} messages={messages} activeRole="developer" activeDeveloperPage="users" user={user}>
      <TranslatedContent locale={localeParam}>
        {/* The account requests: the Developer has no Notifications page (user decision 2026-12-26). Nothing shows while nobody waits. */}
        <DeveloperUsers requests={<>
          <RecoveryRequests locale={locale} messages={messages} requests={recoveryRequests} pollMs={20_000} />
          {registrations.ok && registrations.requests.length === 0 ? null : (
            <Card titleId="developer-requests-title" title={messages.accountReview.title} aria-labelledby="developer-requests-title"><AccountRequestsPanel locale={locale} messages={messages} result={registrations} /></Card>
          )}
        </>} locale={locale} messages={messages} page={result?.page ?? 1} pages={result?.pages ?? null} accounts={result?.accounts ?? []} hasNext={result?.hasNext ?? false} totals={result?.totals ?? null} search={search} role={role ?? null} unavailable={!result} />
      </TranslatedContent>
    </AppShell>
  );
}
