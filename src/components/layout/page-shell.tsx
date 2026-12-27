import type { ComponentProps } from "react";
import { ContentTextSeed } from "@/components/i18n/content-text";
import { AppShell as ClientShell } from "@/components/layout/app-shell";
import { collectTexts } from "@/features/translation/model";
import { lookupTranslations } from "@/features/translation/server";

/** The frame of a page, with the branch name under the person's name already in the reader's language. */
export async function AppShell(props: ComponentProps<typeof ClientShell>) {
  const { dictionary } = await lookupTranslations(props.locale, collectTexts([props.user?.profile?.branch], props.locale));
  return <ContentTextSeed dictionary={dictionary}><ClientShell {...props} /></ContentTextSeed>;
}
