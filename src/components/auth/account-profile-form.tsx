"use client";

import { useActionState } from "react";
import { saveAccountProfile } from "@/features/auth/profile-actions";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { AuthNotice } from "./auth-notice";

type Props = Readonly<{ locale: Locale; messages: Messages }>;

export function AccountProfileForm({ locale, messages }: Props) {
  const copy = messages.onboarding;
  const [state, action, pending] = useActionState(saveAccountProfile, undefined);
  const error = state?.error;

  return (
    <form className="form-stack" action={action} aria-describedby={error ? "profile-error" : undefined}>
      {error && <AuthNotice tone="danger" id="profile-error">{copy.profileErrors[error]}</AuthNotice>}
      <input type="hidden" name="locale" value={locale} />
      <label className="field">
        <span className="field-label">{copy.age}</span>
        <input className="input" type="number" name="age" min="1" step="1" inputMode="numeric" autoComplete="off" placeholder={copy.agePlaceholder} required />
      </label>
      <label className="field">
        <span className="field-label">{copy.branch}</span>
        <input className="input" type="text" name="branch" maxLength={120} autoComplete="off" placeholder={copy.branchPlaceholder} required />
      </label>
      <label className="field">
        <span className="field-label">{copy.shift}</span>
        <input className="input" type="text" name="shift" maxLength={120} autoComplete="off" placeholder={copy.shiftPlaceholder} required />
      </label>
      <button className="btn primary block" type="submit" disabled={pending} aria-busy={pending || undefined}>
        {pending ? messages.auth.pending : copy.saveProfile}
      </button>
    </form>
  );
}
