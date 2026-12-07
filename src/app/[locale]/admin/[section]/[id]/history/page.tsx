import { notFound } from "next/navigation";
import { MovementHistoryContent } from "@/components/admin/trip-pages";
import { AppShell } from "@/components/layout/app-shell";
import { hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { isUuid } from "@/features/tracking/model";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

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

  const user = await requireUser(localeParam, { permission: "dashboard:admin", returnTo: `/trips/${id}/history` });
  if (!hasPermission(user.role, "tracking:manage")) notFound();
  const messages = await getMessages(localeParam);
  const query = await searchParams;

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage="trips" user={user}>
      <MovementHistoryContent locale={localeParam} messages={messages} userId={id} month={first(query.month)} trip={first(query.trip)} />
    </AppShell>
  );
}
