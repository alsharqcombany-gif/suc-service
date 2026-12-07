import { notFound } from "next/navigation";
import { TripDetailContent } from "@/components/admin/trip-pages";
import { AppShell } from "@/components/layout/app-shell";
import { hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { isUuid } from "@/features/tracking/model";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

/** Admin trip detail for one tracked supervisor: /[locale]/admin/trips/[userId] (`tracking:manage`). */
export default async function AdminTripDetailRoute({ params }: { params: Promise<{ locale: string; section: string; id: string }> }) {
  const { locale: localeParam, section, id } = await params;
  if (!isLocale(localeParam) || section !== "trips" || !isUuid(id)) notFound();

  const user = await requireUser(localeParam, { permission: "dashboard:admin", returnTo: `/trips/${id}` });
  if (!hasPermission(user.role, "tracking:manage")) notFound();
  const messages = await getMessages(localeParam);

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage="trips" user={user}>
      <TripDetailContent locale={localeParam} messages={messages} userId={id} />
    </AppShell>
  );
}
