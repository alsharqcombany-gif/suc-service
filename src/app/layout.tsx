import type { Metadata } from "next";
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
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ar" dir="rtl" className={`${cairo.variable} ${plexArabic.variable} ${devanagari.variable} ${nastaliq.variable}`}>
      <body>{children}</body>
    </html>
  );
}
