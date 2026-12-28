import { notFound } from "next/navigation";
import { DataTable } from "@/components/developer/data-tables";
import { AppShell } from "@/components/layout/page-shell";
import { requireDeveloper } from "@/features/developer/access";
import { isTableName, pageFrom } from "@/features/developer/tables";
import { loadTablePage } from "@/features/developer/tables-server";
import { isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";
import { loadTablesMessages } from "@/i18n/messages/tables";

/** The records of one table. */
export default async function DeveloperTablePage({ params, searchParams }: {
  params: Promise<{ locale: string; table: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale, table } = await params;
  if (!isLocale(locale) || !isTableName(table)) notFound();
  const user = await requireDeveloper(locale, `/tables/${table}`);
  const query = await searchParams;
  const one = (key: string) => (Array.isArray(query[key]) ? query[key][0] : query[key]);
  const search = (one("q") ?? "").trim().slice(0, 100);
  const sort = one("sort");
  const descending = one("dir") !== "asc";
  const pageNumber = pageFrom(one("page"));
  const [messages, copy, loaded] = await Promise.all([
    getMessages(locale), loadTablesMessages(locale),
    loadTablePage(user, table, { search, sort: sort && isTableName(sort) ? sort : undefined, descending, page: pageNumber }),
  ]);
  if (loaded === "missing") notFound();
  return (
    <AppShell locale={locale} messages={messages} activeRole="developer" activeDeveloperPage="tables" user={user}>
      <DataTable locale={locale} messages={messages} copy={copy} name={table} page={loaded?.page ?? null} people={loaded?.people ?? new Map()} pageNumber={pageNumber} search={search} sort={sort && loaded?.page.sort === sort ? sort : null} descending={descending} />
    </AppShell>
  );
}
