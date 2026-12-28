import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/page-shell";
import { DeveloperSettings } from "@/components/developer/developer-settings";
import { requireDeveloper } from "@/features/developer/access";
import { loadDeveloperSettings } from "@/features/developer/settings-server";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

/** A job run from here has the time a daily job has (`features/retention/jobs.ts`). */
export const maxDuration = 60;

/** The Developer's Settings (user request 2026-12-28): the switches of the system. */
export default async function DeveloperSettingsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const user = await requireDeveloper(locale, "/settings");
  const [messages, data] = await Promise.all([getMessages(locale), loadDeveloperSettings()]);
  return (
    <AppShell locale={locale} messages={messages} activeRole="developer" activeDeveloperPage="settings" user={user}>
      <DeveloperSettings locale={locale} messages={messages} data={data} />
    </AppShell>
  );
}
