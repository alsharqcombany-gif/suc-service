"use client";

import { useActionState } from "react";
import { updatePassword } from "@/features/auth/actions";
import { submitRecoveryCode } from "@/features/auth/recovery-actions";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { AuthNotice } from "./auth-notice";
import { PasswordInput } from "./password-input";

type FormProps = Readonly<{ locale: Locale; messages: Messages["auth"] }>;

/** The one-time code from technical support, an Admin or the Developer: works on any device, with whichever identifier the person signs in with. */
export function RecoveryCodeForm({ locale, messages }: FormProps) {
  const [state, action, pending] = useActionState(submitRecoveryCode, undefined);
  const error = state?.error;
  const copy = messages.recovery;

  return (
    <form className="form-stack" action={action} noValidate>
      {error && <AuthNotice tone="danger">{messages.errors[error]}</AuthNotice>}
      <input type="hidden" name="locale" value={locale} />
      <label className="field">
        <span className="field-label">{messages.loginIdentifier}</span>
        <input className="input" type="text" name="identifier" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={254}
          defaultValue={state?.email} placeholder={messages.loginIdentifierPlaceholder} data-placeholder-tone="muted" aria-invalid={error === "missingFields" || undefined} required />
      </label>
      <label className="field">
        <span className="field-label">{copy.code}</span>
        <input className="input recovery-code-input" type="text" name="code" dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={20}
          placeholder={copy.codePlaceholder} data-placeholder-tone="muted" aria-describedby="recovery-code-hint" aria-invalid={error === "recoveryCodeInvalid" || error === "missingFields" || undefined} required />
        <small className="field-hint" id="recovery-code-hint">{copy.codeHint}</small>
      </label>
      <button className="btn primary block" type="submit" disabled={pending} aria-busy={pending || undefined}>
        {pending ? messages.pending : copy.submit}
      </button>
    </form>
  );
}

export function NewPasswordForm({ locale, messages }: FormProps) {
  const [state, action, pending] = useActionState(updatePassword, undefined);
  const error = state?.error;
  const invalid = error === "missingFields" || error === "passwordTooShort" || error === "passwordTooLong" || error === "passwordMismatch" || error === "weakPassword" || error === "samePassword";

  return (
    <form className="form-stack" action={action} noValidate>
      {error && <AuthNotice tone="danger">{messages.errors[error]}</AuthNotice>}
      <input type="hidden" name="locale" value={locale} />
      <div className="field">
        <label className="field-label" htmlFor="new-password">{messages.newPassword}</label>
        <PasswordInput id="new-password" className="input" name="password" autoComplete="new-password" minLength={8} placeholder="••••••••" data-placeholder-tone="muted" aria-invalid={invalid || undefined} required showLabel={messages.showPassword} hideLabel={messages.hidePassword} />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="new-password-confirm">{messages.confirmPassword}</label>
        <PasswordInput id="new-password-confirm" className="input" name="confirmPassword" autoComplete="new-password" minLength={8} placeholder="••••••••" data-placeholder-tone="muted" aria-invalid={invalid || undefined} required showLabel={messages.showPassword} hideLabel={messages.hidePassword} />
      </div>
      <button className="btn primary block" type="submit" disabled={pending} aria-busy={pending || undefined}>
        {pending ? messages.pending : messages.savePassword}
      </button>
    </form>
  );
}
