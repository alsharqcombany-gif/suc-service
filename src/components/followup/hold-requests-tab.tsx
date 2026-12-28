import { HoldRequestsList } from "@/components/followup/hold-requests";
import { formatters } from "@/components/fleet/format";
import type { CardTab } from "@/components/layout/tabs";
import type { HoldRequest } from "@/features/work/holds";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/**
 * The urgent task requests as a tab of the Admin and Follow-up activity cards (user request 2026-12-28).
 * No tab when `requests` is undefined: the viewer does not decide them. Null: they could not be loaded.
 */
export function holdRequestsTab(locale: Locale, messages: Messages, requests: HoldRequest[] | null | undefined): CardTab<"holds">[] {
  if (requests === undefined) return [];
  return [{
    key: "holds",
    label: messages.operations.holdQueue.title,
    count: requests && requests.length > 0 ? formatters(locale).number(requests.length) : undefined,
    focusParam: "hold",
    content: <HoldRequestsList locale={locale} messages={messages} requests={requests} />,
  }];
}
