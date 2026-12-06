import { notFound } from "next/navigation";
import { AdminSectionPage } from "@/components/admin/admin-section-page";
import { AppShell } from "@/components/layout/app-shell";
import { requireUser } from "@/features/auth/session";
import { getMessages } from "@/i18n/dictionaries";
import { isAdminSectionKey, isLocale } from "@/i18n/config";

export default async function AdminSectionRoute({ params, searchParams }: { params: Promise<{ locale: string; section: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeParam, section } = await params;
  const { contact, ticket } = await searchParams;
  if (!isLocale(localeParam) || !isAdminSectionKey(section)) notFound();

  const user = await requireUser(localeParam, { permission: "dashboard:admin", returnTo: `/${localeParam}/admin/${section}` });
  const messages = await getMessages(localeParam);

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage={section} user={user}>
      <AdminSectionPage title={messages.navigation.adminPages[section]} section={section} locale={localeParam} messages={messages} initialContactId={typeof contact === "string" ? contact : undefined} user={user} initialTicketId={typeof ticket === "string" ? ticket : undefined} />
    </AppShell>
  );
}
