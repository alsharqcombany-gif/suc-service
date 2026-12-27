import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/page-shell";
import { SyncWorkspace } from "@/components/offline/sync-workspace";
import { isLimitedToTask, requireUser } from "@/features/auth/session";
import { preparedPages } from "@/features/offline/switch";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";

/**
 * What this device holds for the account and whether it was sent (offline work, 2026-12-27). Everything on it is
 * read on the device; the page itself carries no data, so it opens during an active task too.
 */
export default async function AccountSyncPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const user = await requireUser(locale, { returnTo: getLocalizedPath(locale, "account-sync"), duringTask: true });
  const messages = await getMessages(locale);
  return (
    <AppShell locale={locale} messages={messages} activeRole={user.role} activeProfile user={user} taskOnly={await isLimitedToTask(user)}>
      <SyncWorkspace locale={locale} messages={messages} pages={preparedPages(user.role)} />
    </AppShell>
  );
}
