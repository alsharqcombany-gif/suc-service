import { CommunicationsWorkspace } from "@/components/admin/communications-workspace";
import { loadCommunications } from "@/features/communications/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { TranslatedContent } from "@/components/i18n/translated-content";

type Props = Readonly<{ locale: Locale; messages: Messages; retryHref?: string; initialContactId?: string }>;

/** Loads eligible contacts on the server (signed-in session; the database re-checks every rule). */
export async function CommunicationsPage({ locale, messages, retryHref, initialContactId }: Props) {
  const result = await loadCommunications({ opening: true, keep: initialContactId });
  return (
    <TranslatedContent locale={locale}>
      <CommunicationsWorkspace
        locale={locale}
        messages={messages}
        retryHref={retryHref ?? `/communications`}
        initialContactId={initialContactId}
        state={result.ok ? { kind: "ready", currentUserId: result.data.currentUserId, contacts: result.data.contacts, directory: result.data.directory, groups: result.data.groups, pins: result.data.pins, isAdmin: result.data.isAdmin, messagesClosed: result.data.messagesClosed, threadFeatures: result.data.threadFeatures } : { kind: "error", reason: result.reason }}
      />
    </TranslatedContent>
  );
}

export function CommunicationsLoading({ locale, messages }: Props) {
  return <CommunicationsWorkspace locale={locale} messages={messages} state={{ kind: "loading" }} />;
}
