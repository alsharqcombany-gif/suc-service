import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { LOCALE_COOKIE, resolveLocale } from "@/features/auth/clean-routes";
import { getDirection } from "@/i18n/config";
import { Cairo, IBM_Plex_Sans_Arabic, Noto_Nastaliq_Urdu, Noto_Sans_Devanagari } from "next/font/google";
import "./globals.css";
// Phone and tablet layer; must load after globals.css.
import "./responsive.css";

const cairo = Cairo({ subsets: ["arabic", "latin"], weight: ["400", "500", "600", "700", "800", "900"], variable: "--font-cairo", display: "swap" });
const plexArabic = IBM_Plex_Sans_Arabic({ subsets: ["arabic", "latin"], weight: ["400", "500", "600", "700"], variable: "--font-ibm-plex-sans-arabic", display: "swap" });
const devanagari = Noto_Sans_Devanagari({ subsets: ["devanagari", "latin"], weight: ["400", "500", "600", "700"], variable: "--font-devanagari", display: "swap" });
const nastaliq = Noto_Nastaliq_Urdu({ subsets: ["arabic", "latin"], weight: ["400"], variable: "--font-nastaliq-urdu", display: "swap" });

export const metadata: Metadata = {
  title: "SUC Services",
  description: "SUC Services vehicle maintenance and operations.",
  // Home-screen shortcut on iPhone: its name under the icon (the icon itself is src/app/apple-icon.png).
  appleWebApp: { capable: true, title: "SUC", statusBarStyle: "default" },
};

/**
 * The document language and direction follow the page's locale, chosen the
 * same way the proxy routes it (saved cookie, else the browser's languages),
 * so screen readers read English pages as English (QA-A11Y-01).
 */
export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const locale = resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value, (await headers()).get("accept-language"));
  return (
    <html lang={locale} dir={getDirection(locale)} className={`${cairo.variable} ${plexArabic.variable} ${devanagari.variable} ${nastaliq.variable}`}>
      <body>{children}</body>
    </html>
  );
}
