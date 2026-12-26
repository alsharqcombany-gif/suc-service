import "server-only";
import type { CurrentUser } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { listRegistrationRequests } from "@/features/registration/server";
import { loadViewAsOptions, reportViewAsError, type ViewAsOptions } from "@/features/view-as/server";
import { getLocalizedPath, type Locale } from "@/i18n/config";

/** Server data behind the page header's notification bell and "Switch account" button. */
export type PageHeaderContext = Readonly<{
  notificationsHref?: string;
  notificationCount?: number;
  /** "Switch account" choices: omitted without `accounts:view-as`; null when they could not be loaded. */
  viewAs?: ViewAsOptions | null;
}>;

/**
 * Loads the page header's controls for the signed-in user: the registration
 * requests bell (with `accounts:review` and a Notifications page, so never the Developer) and the "Switch account" choices
 * (with `accounts:view-as`). Each action re-checks its permission on the server.
 */
export async function loadPageHeaderContext(user: CurrentUser, locale: Locale): Promise<PageHeaderContext> {
  const canReview = hasPermission(user.role, "accounts:review") && hasPermission(user.role, "notifications:operational");
  const [pendingRequests, viewAs] = await Promise.all([
    canReview ? listRegistrationRequests() : Promise.resolve(null),
    user.role && hasPermission(user.role, "accounts:view-as")
      ? loadViewAsOptions().catch((error: unknown) => { reportViewAsError("options", error); return null; })
      : Promise.resolve(undefined),
  ]);
  return {
    notificationsHref: canReview ? getLocalizedPath(locale, "notifications") : undefined,
    notificationCount: canReview && pendingRequests?.ok ? pendingRequests.requests.length : undefined,
    viewAs,
  };
}
