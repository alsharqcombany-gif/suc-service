"use server";

import { authorize } from "@/features/auth/session";
import { defaultLocale, isLocale } from "@/i18n/config";
import { loadPageHeaderContext, type PageHeaderContext } from "./server";

/**
 * Data for the sidebar profile menu (notifications link and count, "Switch
 * account" choices), loaded when the menu first opens. Read only; each part
 * follows the signed-in (or viewed) account's own permissions, re-checked by
 * the loaders, and the "Switch account" action re-checks on start.
 */
export async function fetchProfileMenuContext(locale: string): Promise<PageHeaderContext | null> {
  const auth = await authorize(undefined, { readOnly: true });
  if (!auth.ok) return null;
  return loadPageHeaderContext(auth.user, isLocale(locale) ? locale : defaultLocale);
}
