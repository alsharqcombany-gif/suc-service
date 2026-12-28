import "server-only";

import { isLocale } from "@/i18n/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isViewTabRequest } from "./session";

/**
 * Saves the language in the person's own account (`user_metadata.language`; display only, never used for
 * authorization). `user_metadata.locale` is another thing: the language of the registration form.
 * Signed out there is nothing to save, and a view of another account changes nothing.
 */
export async function saveAccountLocale(locale: unknown): Promise<"saved" | "signedOut" | "failed"> {
  if (typeof locale !== "string" || !isLocale(locale) || (await isViewTabRequest())) return "failed";
  try {
    const supabase = await createSupabaseServerClient();
    const { data } = await supabase.auth.getUser();
    if (!data.user) return "signedOut";
    if (data.user.user_metadata?.language === locale) return "saved";
    const { error } = await supabase.auth.updateUser({ data: { language: locale } });
    return error ? "failed" : "saved";
  } catch {
    return "failed";
  }
}
