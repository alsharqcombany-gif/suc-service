"use client";

import { useState } from "react";
import { Card } from "@/components/layout/card";
import { useViewOnly } from "@/components/layout/view-only";
import { getDirection, localeLabels, locales, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { saveLocaleAndReload } from "./save-locale";

/** Profile page: the language saved in the account (every role). The language button in the header saves the same choice. */
export function AccountLanguageCard({ locale, messages }: Readonly<{ locale: Locale; messages: Messages }>) {
  const copy = messages.translation.account;
  const viewOnly = useViewOnly();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function choose(next: Locale) {
    if (busy || next === locale) return;
    setBusy(true);
    setFailed(false);
    if (!(await saveLocaleAndReload(next, true))) { setFailed(true); setBusy(false); }
  }
  return (
    <Card kind="content" className="account-language" titleId="account-language-title" aria-labelledby="account-language-title" title={copy.title} description={copy.description}>
      <div className="account-language-choices" role="radiogroup" aria-labelledby="account-language-title" aria-busy={busy || undefined}>
        {locales.map((code) => (
          <label key={code} className={code === locale ? "is-chosen" : undefined}>
            <input type="radio" name="account-language" value={code} checked={code === locale} disabled={busy || viewOnly} onChange={() => void choose(code)} />
            <span lang={code} dir={getDirection(code)}>{localeLabels[code]}</span>
          </label>
        ))}
      </div>
      {failed ? <p className="notice tone-danger" role="alert">{copy.failed}</p> : null}
    </Card>
  );
}
