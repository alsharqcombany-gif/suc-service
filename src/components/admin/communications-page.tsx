import { CommunicationsWorkspace } from "@/components/admin/communications-workspace";
import { loadCommunications } from "@/features/communications/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{ locale: Locale; messages: Messages; retryHref?: string; initialContactId?: string }>;

/** Loads eligible contacts on the server (signed-in session; the database re-checks every rule). */
export async function CommunicationsPage({ locale, messages, retryHref, initialContactId }: Props) {
  // Taken before loading, so the Messages badge is cleared only through what this page shows.
  const loadedAt = new Date().toISOString();
  const result = await loadCommunications();
  return (
    <CommunicationsWorkspace
      locale={locale}
      messages={messages}
      retryHref={retryHref ?? `/communications`}
      initialContactId={initialContactId}
      loadedAt={loadedAt}
      state={result.ok ? { kind: "ready", currentUserId: result.data.currentUserId, contacts: result.data.contacts } : { kind: "error", reason: result.reason }}
    />
  );
}

export function CommunicationsLoading({ locale, messages }: Props) {
  return <CommunicationsWorkspace locale={locale} messages={messages} state={{ kind: "loading" }} />;
}
