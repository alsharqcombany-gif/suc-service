import { notFound } from "next/navigation";
import { DataRecord } from "@/components/developer/data-tables";
import { AppShell } from "@/components/layout/page-shell";
import { requireDeveloper } from "@/features/developer/access";
import { isTableName } from "@/features/developer/tables";
import { loadTablePage } from "@/features/developer/tables-server";
import { isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";
import { loadTablesMessages } from "@/i18n/messages/tables";

/** One record of a table; the query is its key (`?id=…`). */
export default async function DeveloperRecordPage({ params, searchParams }: {
  params: Promise<{ locale: string; table: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale, table } = await params;
  if (!isLocale(locale) || !isTableName(table)) notFound();
  const user = await requireDeveloper(locale, `/tables/${table}`);
  const match = Object.fromEntries(Object.entries(await searchParams).filter((entry): entry is [string, string] => typeof entry[1] === "string" && isTableName(entry[0]) && entry[1].length <= 1024));
  const [messages, copy, loaded] = await Promise.all([getMessages(locale), loadTablesMessages(locale), loadTablePage(user, table, { match })]);
  if (loaded === "missing") notFound();
  return (
    <AppShell locale={locale} messages={messages} activeRole="developer" activeDeveloperPage="tables" user={user}>
      <DataRecord locale={locale} messages={messages} copy={copy} name={table} page={loaded?.page ?? null} people={loaded?.people ?? new Map()} />
    </AppShell>
  );
}
