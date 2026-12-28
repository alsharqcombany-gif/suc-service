import { Card } from "@/components/layout/card";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { SETUP_VARIABLES } from "@/features/developer/settings";
import type { DeveloperSettingsData } from "@/features/developer/settings-server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { SettingsControls } from "./settings-controls";

/** Settings: what the Developer opens, closes and runs (user request 2026-12-28), then the keys that can only be set outside the app. */
export function DeveloperSettings({ locale, messages, data }: Readonly<{ locale: Locale; messages: Messages; data: DeveloperSettingsData }>) {
  const page = messages.developerPage;
  const copy = page.settings;
  return <>
    <DashboardHeader title={messages.navigation.developerPages.settings} description={page.settingsDescription} messages={messages} showControls={false} showHeaderImage={false} />
    <SettingsControls locale={locale} messages={messages} data={data} />
    {data.missing.length > 0 ? (
      <Card kind="content" className="developer-settings-group" titleId="settings-missing" title={copy.missing.title} description={copy.missing.description} aria-labelledby="settings-missing" actions={<div className="setting-links">
        <a className="btn secondary sm" href="https://vercel.com/dashboard" target="_blank" rel="noreferrer">{copy.openVercel}</a>
        <a className="btn secondary sm" href={data.supabaseHref} target="_blank" rel="noreferrer">{copy.openSupabase}</a>
      </div>}>
        <ul className="setting-list">
          {data.missing.map((key) => (
            <li key={key} className="setting-row is-plain">
              <div className="setting-copy"><strong>{copy.missing.items[key].title}</strong><p>{copy.missing.items[key].next}</p></div>
              <code dir="ltr">{SETUP_VARIABLES[key]}</code>
            </li>
          ))}
        </ul>
      </Card>
    ) : null}
  </>;
}
