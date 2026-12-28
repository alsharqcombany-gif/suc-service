import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/page-shell";
import { DeveloperEvents } from "@/components/developer/system-events";
import { requireDeveloper } from "@/features/developer/access";
import { loadSystemEvents, watchSystemLater } from "@/features/developer/events-server";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

/** The Developer's notifications (user request 2026-12-28): the system's own problems and events, nothing operational. */
export default async function DeveloperNotificationsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const user = await requireDeveloper(locale, "/notifications");
  const [messages, events] = await Promise.all([
    getMessages(locale),
    loadSystemEvents().catch((error: unknown) => {
      console.error(JSON.stringify({ level: "error", source: "system-events:page", message: error instanceof Error ? error.message.slice(0, 200) : "unknown" }));
      return null;
    }),
  ]);
  // What it finds reaches this page through the live updates.
  watchSystemLater();
  return (
    <AppShell locale={locale} messages={messages} activeRole="developer" activeDeveloperPage="notifications" user={user}>
      <DeveloperEvents locale={locale} messages={messages} events={events} />
    </AppShell>
  );
}
