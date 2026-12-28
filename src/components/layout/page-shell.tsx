import type { ComponentProps } from "react";
import { ContentTextSeed } from "@/components/i18n/content-text";
import { AppShell as ClientShell } from "@/components/layout/app-shell";
import { loadControls } from "@/features/controls/server";
import { offlineSetup } from "@/features/offline/flag";
import { collectTexts } from "@/features/translation/model";
import { lookupTranslations } from "@/features/translation/server";

/** The frame of a page, with the branch name under the person's name already in the reader's language. */
export async function AppShell(props: Omit<ComponentProps<typeof ClientShell>, "offline" | "maintenance">) {
  const { user } = props;
  // Not while another account is viewed: nothing may be recorded in its name, and its pages are never kept.
  const [{ dictionary }, offline, controls] = await Promise.all([
    lookupTranslations(props.locale, collectTexts([user?.profile?.branch], props.locale)),
    user && !user.viewedBy ? offlineSetup(user) : null,
    loadControls(),
  ]);
  return <ContentTextSeed dictionary={dictionary}><ClientShell {...props} offline={offline} maintenance={controls.maintenance} /></ContentTextSeed>;
}
