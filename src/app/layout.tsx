import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { LOCALE_COOKIE, resolveLocale } from "@/features/auth/clean-routes";
import { getDirection } from "@/i18n/config";
import { Cairo, IBM_Plex_Sans_Arabic, Noto_Nastaliq_Urdu, Noto_Sans_Devanagari } from "next/font/google";
import { KeyboardViewport } from "@/components/layout/keyboard-viewport";
import { Splash } from "@/components/layout/splash";
import "./globals.css";
// Phone and tablet layer; must load after globals.css.
import "./responsive.css";
import "./tour.css";

const cairo = Cairo({ subsets: ["arabic", "latin"], weight: ["400", "500", "600", "700", "800", "900"], variable: "--font-cairo", display: "swap" });
const plexArabic = IBM_Plex_Sans_Arabic({ subsets: ["arabic", "latin"], weight: ["400", "500", "600", "700"], variable: "--font-ibm-plex-sans-arabic", display: "swap" });
// Hindi and Urdu letters (280 KB) load only for pages that use them: preloaded, they held back every first page on a slow network.
const devanagari = Noto_Sans_Devanagari({ preload: false, subsets: ["devanagari", "latin"], weight: ["400", "500", "600", "700"], variable: "--font-devanagari", display: "swap" });
const nastaliq = Noto_Nastaliq_Urdu({ preload: false, subsets: ["arabic", "latin"], weight: ["400"], variable: "--font-nastaliq-urdu", display: "swap" });

export const metadata: Metadata = {
  title: "SUC Services",
  description: "SUC Services vehicle maintenance and operations.",
  // Home-screen shortcut on iPhone: its name under the icon (the icon itself is src/app/apple-icon.png).
  appleWebApp: { capable: true, title: "SUC", statusBarStyle: "default" },
};

// Android status bar color: the app bar's navy (--suc-color-brand). Same value as src/app/manifest.ts.
// `interactiveWidget`: on Android the keyboard shrinks the page instead of covering it (iPhone: KeyboardViewport).
// `viewportFit`: gives `env(safe-area-inset-*)` its values (home indicator, notch); used in responsive.css.
export const viewport: Viewport = { themeColor: "#253d93", interactiveWidget: "resizes-content", viewportFit: "cover" };

/**
 * The document language and direction follow the page's locale, chosen the
 * same way the proxy routes it (saved cookie, else the browser's languages),
 * so screen readers read English pages as English (QA-A11Y-01).
 */
export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const locale = resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value, (await headers()).get("accept-language"));
  return (
    <html lang={locale} dir={getDirection(locale)} className={`${cairo.variable} ${plexArabic.variable} ${devanagari.variable} ${nastaliq.variable}`} suppressHydrationWarning>
      {/* suppressHydrationWarning: the splash script marks <html> before React starts. */}
      <body><Splash /><KeyboardViewport />{children}</body>
    </html>
  );
}
