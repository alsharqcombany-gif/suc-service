import { notFound } from "next/navigation";
import { MovementHistoryContent } from "@/components/admin/trip-pages";
import { AppShell } from "@/components/layout/page-shell";
import { hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { isUuid } from "@/features/tracking/model";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** Follow-up movement history for one person: /[locale]/followup/trips/[userId]/history (`tracking:manage`), same as Admin. */
export default async function FollowupMovementHistoryRoute({ params, searchParams }: { params: Promise<{ locale: string; section: string; id: string }>; searchParams: SearchParams }) {
  const { locale: localeParam, section, id } = await params;
  if (!isLocale(localeParam) || section !== "trips" || !isUuid(id)) notFound();

  const user = await requireUser(localeParam, { permission: "dashboard:followup", returnTo: `/trips/${id}/history` });
  if (!hasPermission(user.role, "tracking:manage")) notFound();
  const messages = await getMessages(localeParam);
  const query = await searchParams;

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="followup" activeFollowupPage="trips" user={user}>
      <TranslatedContent locale={localeParam}>
        <MovementHistoryContent locale={localeParam} messages={messages} userId={id} month={first(query.month)} trip={first(query.trip)} />
      </TranslatedContent>
    </AppShell>
  );
}
