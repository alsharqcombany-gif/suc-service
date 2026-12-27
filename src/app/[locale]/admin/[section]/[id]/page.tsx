import { notFound } from "next/navigation";
import { Suspense } from "react";
import { TripDetailContent } from "@/components/admin/trip-pages";
import { FollowupLoading, MonitorCardPage } from "@/components/followup/pages";
import { AppShell } from "@/components/layout/page-shell";
import { requireUser } from "@/features/auth/session";
import { isUuid } from "@/features/tracking/model";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Admin record pages: /[locale]/admin/trips/[userId], one tracked person's trip (`tracking:manage`), and
 * /[locale]/admin/cards/[cardId], one maintenance card read-only (`branches:manage`, 2026-12-17: notifications,
 * delays, extension requests, and activities open the exact card).
 */
export default async function AdminRecordRoute({ params }: { params: Promise<{ locale: string; section: string; id: string }> }) {
  const { locale: localeParam, section, id } = await params;
  if (!isLocale(localeParam) || (section !== "trips" && section !== "cards") || !isUuid(id)) notFound();

  const user = await requireUser(localeParam, { permission: section === "trips" ? "tracking:manage" : "branches:manage", returnTo: `/${section}/${id}` });
  const messages = await getMessages(localeParam);

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage={section === "trips" ? "trips" : "dashboard"} user={user}>
      <TranslatedContent locale={localeParam}>
        {section === "trips"
          ? <TripDetailContent locale={localeParam} messages={messages} userId={id} />
          : <Suspense fallback={<FollowupLoading messages={messages} />}><MonitorCardPage locale={localeParam} messages={messages} user={user} cardId={id} /></Suspense>}
      </TranslatedContent>
    </AppShell>
  );
}
