import { notFound, redirect } from "next/navigation";
import { getLocalizedPath, isLocale } from "@/i18n/config";

/**
 * The former welcome page: a second branded screen that only a first visit in a browser showed, while the installed
 * app opened with its splash. One splash now covers every launch (2026-12-26); old bookmarks go to sign-in.
 */
export default async function StartPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  redirect(getLocalizedPath(locale, "login"));
}
