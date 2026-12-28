import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE, LOCALE_PICKED_COOKIE, LOCALE_PICKED_MAX_AGE } from "@/features/auth/clean-routes";
import type { Locale } from "@/i18n/config";

/** The page never waits longer than this for the account to be saved. */
const SAVE_WAIT_MS = 4_000;

async function saveInAccount(locale: Locale): Promise<"saved" | "signedOut" | "failed"> {
  const response = await fetch("/api/account/locale", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ locale }), credentials: "same-origin" });
  const { result } = (await response.json()) as { result?: unknown };
  return result === "saved" || result === "signedOut" ? result : "failed";
}

/**
 * Shows the app in the chosen language: saves it in the account, puts it in the `suc-locale` cookie and reloads the same
 * clean URL; the proxy renders every later page in that language. Signed out, the choice also marks the device for a
 * few minutes, so signing in keeps it and saves it in the account.
 *
 * `strict` (the account's own setting): nothing changes unless the account was saved. Elsewhere this device changes
 * anyway. Returns false when nothing changed.
 */
export async function saveLocaleAndReload(nextLocale: Locale, strict = false): Promise<boolean> {
  const saved = await Promise.race([
    saveInAccount(nextLocale).catch(() => "failed" as const),
    new Promise<"failed">((resolve) => setTimeout(() => resolve("failed"), SAVE_WAIT_MS)),
  ]);
  if (strict && saved !== "saved") return false;
  const secure = window.location.protocol === "https:" ? "; secure" : "";
  document.cookie = `${LOCALE_COOKIE}=${nextLocale}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; samesite=lax${secure}`;
  if (saved === "signedOut") document.cookie = `${LOCALE_PICKED_COOKIE}=1; path=/; max-age=${LOCALE_PICKED_MAX_AGE}; samesite=lax${secure}`;
  window.location.reload();
  return true;
}
