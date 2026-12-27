import { SupportWorkspace } from "@/components/support/support-workspace";
import type { CurrentUser } from "@/features/auth/session";
import { isTicketId } from "@/features/support/model";
import { loadSupportWorkspace, reportSupportError, supportActorOf, supportErrorFrom } from "@/features/support/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { TranslatedContent } from "@/components/i18n/translated-content";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  /** Server-verified user from requireUser(); the data layer re-scopes every query to it. */
  user: CurrentUser & { role: NonNullable<CurrentUser["role"]> };
  title: string;
  /** `?ticket=` from the URL: opens that ticket if the user may see it. */
  initialTicketId?: string;
}>;

/** Technical Support for every role: own tickets, or every ticket with `support:manage`. */
export async function SupportPage({ locale, messages, user, title, initialTicketId }: Props) {
  const actor = supportActorOf(user);
  if (!user.permissions.includes("support:use")) {
    return <TranslatedContent locale={locale}><SupportWorkspace locale={locale} messages={messages} title={title} currentUserId={user.id} canManage={false} state={{ kind: "error", reason: "forbidden" }} /></TranslatedContent>;
  }
  let state: Parameters<typeof SupportWorkspace>[0]["state"];
  try {
    const data = await loadSupportWorkspace(actor);
    state = { kind: "ready", tickets: data.tickets };
  } catch (error) {
    reportSupportError("page", error);
    const reason = supportErrorFrom(error);
    state = { kind: "error", reason: reason === "notConfigured" ? "notConfigured" : "unavailable" };
  }
  return (
    <TranslatedContent locale={locale}>
      <SupportWorkspace
        locale={locale}
        messages={messages}
        title={title}
        currentUserId={user.id}
        canManage={actor.manage}
        state={state}
        initialTicketId={isTicketId(initialTicketId) ? initialTicketId : undefined}
      />
    </TranslatedContent>
  );
}
