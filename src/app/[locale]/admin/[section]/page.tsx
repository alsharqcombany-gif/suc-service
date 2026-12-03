import { notFound } from "next/navigation";
import { AdminSectionPage } from "@/components/admin/admin-section-page";
import { AppShell } from "@/components/layout/app-shell";
import { requireUser } from "@/features/auth/session";
import { getMessages } from "@/i18n/dictionaries";
import { isAdminSectionKey, isLocale } from "@/i18n/config";

export default async function AdminSectionRoute({ params }: { params: Promise<{ locale: string; section: string }> }) {
  const { locale: localeParam, section } = await params;
  if (!isLocale(localeParam) || !isAdminSectionKey(section)) notFound();

  const user = await requireUser(localeParam, { permission: "dashboard:admin", returnTo: `/${localeParam}/admin/${section}` });
  const messages = await getMessages(localeParam);

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage={section} user={user}>
      <AdminSectionPage title={messages.navigation.adminPages[section]} section={section} locale={localeParam} messages={messages} />
    </AppShell>
  );
}
