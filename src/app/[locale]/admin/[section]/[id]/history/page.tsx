import { notFound } from "next/navigation";
import { MovementHistoryContent } from "@/components/admin/trip-pages";
import { AppShell } from "@/components/layout/page-shell";
import { requireUser } from "@/features/auth/session";
import { isUuid } from "@/features/tracking/model";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/**
 * Admin movement history for one person: /[locale]/admin/trips/[userId]/history
 * (`tracking:manage`). Lists the trips that started in a month (?month=YYYY-MM,
 * Asia/Riyadh) and draws a selected trip's (?trip=) recorded GPS route.
 */
export default async function AdminMovementHistoryRoute({ params, searchParams }: { params: Promise<{ locale: string; section: string; id: string }>; searchParams: SearchParams }) {
  const { locale: localeParam, section, id } = await params;
  if (!isLocale(localeParam) || section !== "trips" || !isUuid(id)) notFound();

  const user = await requireUser(localeParam, { permission: "tracking:manage", returnTo: `/trips/${id}/history` });
  const messages = await getMessages(localeParam);
  const query = await searchParams;

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage="trips" user={user}>
      <TranslatedContent locale={localeParam}>
        <MovementHistoryContent locale={localeParam} messages={messages} userId={id} month={first(query.month)} trip={first(query.trip)} />
      </TranslatedContent>
    </AppShell>
  );
}
