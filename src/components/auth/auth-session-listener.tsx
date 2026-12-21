"use client";

import { useEffect } from "react";
import { loginPath } from "@/features/auth/routes";
import { closeLiveConnection } from "@/components/layout/live-connection";
import type { Locale } from "@/i18n/config";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

/**
 * Keeps the session fresh while a dashboard tab stays open (the browser client
 * refreshes tokens in the background) and sends the user to sign-in when the
 * session ends or can no longer be refreshed. Rendering decisions remain on the server.
 */
export function AuthSessionListener({ locale }: Readonly<{ locale: Locale }>) {
  useEffect(() => {
    let supabase: ReturnType<typeof createSupabaseBrowserClient>;
    try {
      supabase = createSupabaseBrowserClient();
    } catch {
      // Missing public config in this build: the server still enforces sessions.
      return;
    }
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event !== "SIGNED_OUT") return;
      closeLiveConnection();
      window.location.assign(loginPath(locale, { error: "sessionExpired" }));
    });
    return () => data.subscription.unsubscribe();
  }, [locale]);

  return null;
}
