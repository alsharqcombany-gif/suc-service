import { notFound } from "next/navigation";
import { DataTablesList } from "@/components/developer/data-tables";
import { AppShell } from "@/components/layout/page-shell";
import { requireDeveloper } from "@/features/developer/access";
import { loadTables } from "@/features/developer/tables-server";
import { isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";
import { loadTablesMessages } from "@/i18n/messages/tables";

/** Every table of the system (user request 2026-12-28). Reading only. */
export default async function DeveloperTablesPage({ params, searchParams }: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ q?: string | string[]; data?: string | string[] }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const user = await requireDeveloper(locale, "/tables");
  const query = await searchParams;
  const search = (Array.isArray(query.q) ? query.q[0] : query.q ?? "").trim().slice(0, 60);
  const [messages, copy, tables] = await Promise.all([getMessages(locale), loadTablesMessages(locale), loadTables()]);
  return (
    <AppShell locale={locale} messages={messages} activeRole="developer" activeDeveloperPage="tables" user={user}>
      <DataTablesList locale={locale} messages={messages} copy={copy} tables={tables} search={search} withData={query.data === "1"} />
    </AppShell>
  );
}
