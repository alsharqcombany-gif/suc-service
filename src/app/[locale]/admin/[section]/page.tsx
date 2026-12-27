import { notFound } from "next/navigation";
import { AdminSectionPage } from "@/components/admin/admin-section-page";
import { AppShell } from "@/components/layout/page-shell";
import type { Permission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { getMessages } from "@/i18n/dictionaries";
import { isAdminSectionKey, isLocale, type AdminSectionKey } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

/** The Admin holds all of them. The Developer opens some of these pages, never those about vehicles (2026-12-26). */
const SECTION_PERMISSION: Readonly<Record<AdminSectionKey, Permission>> = {
  branches: "branches:manage",
  reports: "reports:view",
  excellence: "excellence:view-all",
  trips: "tracking:manage",
  saved: "saved:use",
  communications: "communications:manage",
  vault: "vault:manage",
  support: "support:use",
};

export default async function AdminSectionRoute({ params, searchParams }: { params: Promise<{ locale: string; section: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeParam, section } = await params;
  const { contact, ticket, tab, month, branch, focus, role, kind, entry, supervisor } = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
  if (!isLocale(localeParam) || !isAdminSectionKey(section)) notFound();

  const user = await requireUser(localeParam, { permission: SECTION_PERMISSION[section], returnTo: `/${section}` });
  const messages = await getMessages(localeParam);

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage={section} user={user}>
      <TranslatedContent locale={localeParam}>
        <AdminSectionPage title={messages.navigation.adminPages[section]} section={section} locale={localeParam} messages={messages} initialContactId={typeof contact === "string" ? contact : undefined} user={user} initialTicketId={typeof ticket === "string" ? ticket : undefined} reportsQuery={section === "reports" ? { tab: one(tab), month: one(month), branch: one(branch), focus: one(focus), role: one(role) } : undefined} excellenceQuery={section === "excellence" ? { tab: one(tab), branch: one(branch) } : undefined} vaultQuery={section === "vault" ? { kind: one(kind), month: one(month), tab: one(tab), entry: one(entry), supervisor: one(supervisor) } : undefined} />
      </TranslatedContent>
    </AppShell>
  );
}
