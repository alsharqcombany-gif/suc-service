"use client";

import { useState, type FormEvent } from "react";
import { fill } from "@/components/fleet/format";
import { RecoveryCodeButton } from "@/components/developer/recovery-code";
import type { RecoverySearch } from "@/features/auth/recovery";
import { searchRecoveryAccountsAction } from "@/features/auth/recovery-actions";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/**
 * Admin, first in the account requests (2026-12-26; the Developer has the same button on the Users page): find the person who forgot their password and make
 * their code. Their request then appears below, to be confirmed on the phone, so one person can manage all of it here.
 */
export function RecoveryAccounts({ locale, messages }: Readonly<{ locale: Locale; messages: Messages }>) {
  const copy = messages.accountReview.recovery;
  const [busy, setBusy] = useState(false);
  // undefined: nothing searched yet; null: could not be read.
  const [found, setFound] = useState<RecoverySearch | undefined>(undefined);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = String(new FormData(event.currentTarget).get("q") ?? "").trim();
    if (!query) return setFound(undefined);
    setBusy(true);
    setFound(await searchRecoveryAccountsAction(query).catch(() => null));
    setBusy(false);
  }

  return (
    <section className="recovery-requests" aria-labelledby="recovery-accounts-title">
      <h2 id="recovery-accounts-title">{copy.findTitle}</h2>
      <p>{copy.findHint}</p>
      <form className="recovery-search" role="search" onSubmit={(event) => void submit(event)}>
        <input className="input" type="search" name="q" maxLength={100} autoComplete="off" aria-label={copy.findLabel} placeholder={copy.findLabel} required />
        <button className="btn primary" type="submit" disabled={busy} aria-busy={busy || undefined}>{copy.find}</button>
      </form>
      {found === null ? <p className="notice tone-danger" role="alert">{copy.findFailed}</p> : null}
      {found && found.accounts.length === 0 ? <p className="notice" role="status">{copy.findNone}</p> : null}
      {found && found.accounts.length > 0 ? (
        <ul>
          {found.accounts.map((account) => (
            <li key={account.id}>
              <div>
                <strong>{account.name}</strong>
                <small>{messages.navigation.roles[account.role]} · <bdi dir="ltr">{account.identifier}</bdi></small>
              </div>
              <RecoveryCodeButton locale={locale} messages={messages} account={account} />
            </li>
          ))}
        </ul>
      ) : null}
      {found?.more ? <p role="status">{fill(copy.findMore, { count: new Intl.NumberFormat(locale).format(found.accounts.length) })}</p> : null}
    </section>
  );
}
