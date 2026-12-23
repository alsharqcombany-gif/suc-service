import { notFound } from "next/navigation";
import { AdminSectionPage } from "@/components/admin/admin-section-page";
import { AppShell } from "@/components/layout/app-shell";
import { requireUser } from "@/features/auth/session";
import { getMessages } from "@/i18n/dictionaries";
import { isAdminSectionKey, isLocale } from "@/i18n/config";

export default async function AdminSectionRoute({ params, searchParams }: { params: Promise<{ locale: string; section: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeParam, section } = await params;
  const { contact, ticket, tab, month, branch, focus, role, kind, entry, supervisor } = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
  if (!isLocale(localeParam) || !isAdminSectionKey(section)) notFound();

  const user = await requireUser(localeParam, { permission: section === "excellence" ? "excellence:view-all" : "dashboard:admin", returnTo: `/${section}` });
  const messages = await getMessages(localeParam);

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage={section} user={user}>
      <AdminSectionPage title={messages.navigation.adminPages[section]} section={section} locale={localeParam} messages={messages} initialContactId={typeof contact === "string" ? contact : undefined} user={user} initialTicketId={typeof ticket === "string" ? ticket : undefined} reportsQuery={section === "reports" ? { tab: one(tab), month: one(month), branch: one(branch), focus: one(focus), role: one(role) } : undefined} excellenceQuery={section === "excellence" ? { tab: one(tab), branch: one(branch) } : undefined} vaultQuery={section === "vault" ? { kind: one(kind), month: one(month), tab: one(tab), entry: one(entry), supervisor: one(supervisor) } : undefined} />
    </AppShell>
  );
}
