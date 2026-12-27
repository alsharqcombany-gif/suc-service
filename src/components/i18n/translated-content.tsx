import type { ReactNode } from "react";
import { ContentTextSeed } from "@/components/i18n/content-text";
import { collectTexts } from "@/features/translation/model";
import { lookupTranslations } from "@/features/translation/server";
import type { Locale } from "@/i18n/config";

/**
 * Around a part of a page whose data is loaded (Server Component): finds the texts in the props of `children`, reads
 * their translations in one query, and hands them over, so the page arrives translated. Without it the page still
 * works: the browser asks for the texts it shows, a moment later.
 */
export async function TranslatedContent({ locale, children }: Readonly<{ locale: Locale; children: ReactNode }>) {
  const { dictionary } = await lookupTranslations(locale, collectTexts(children, locale));
  return <ContentTextSeed dictionary={dictionary}>{children}</ContentTextSeed>;
}
