"use client";

import { useActionState, useState } from "react";
import { requestPasswordReset, updatePassword } from "@/features/auth/actions";
import { submitRecoveryCode } from "@/features/auth/recovery-actions";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { AuthNotice } from "./auth-notice";

type FormProps = Readonly<{ locale: Locale; messages: Messages["auth"] }>;

/** The one-time code given by the Developer (2026-12-24): works on any device, with whichever identifier the person signs in with. */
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

export function PasswordResetRequestForm({ locale, messages }: FormProps) {
  const [state, action, pending] = useActionState(requestPasswordReset, undefined);
  /** The answer after which the person asked for the form again. */
  const [reopened, setReopened] = useState<typeof state>(undefined);
  const error = state?.error;

  if (state?.status === "sent" && reopened !== state) {
    return (
      <div className="form-stack">
        <AuthNotice tone="success">{messages.resetLinkSent}</AuthNotice>
        <p className="field-hint">{messages.resetNotArrived}</p>
        <button className="btn secondary block" type="button" onClick={() => setReopened(state)}>{messages.resetSendAgain}</button>
      </div>
    );
  }

  return (
    <form className="form-stack" action={action} noValidate>
      {error && <AuthNotice tone="danger">{messages.errors[error]}</AuthNotice>}
      <input type="hidden" name="locale" value={locale} />
      <label className="field">
        <span className="field-label">{messages.email}</span>
        <input
          className="input"
          type="email"
          name="email"
          autoComplete="email"
          defaultValue={state?.email}
          placeholder={messages.emailPlaceholder}
          data-placeholder-tone="muted"
          aria-invalid={error === "invalidEmail" || error === "missingFields" ? true : undefined}
          required
        />
      </label>
      <button className="btn primary block" type="submit" disabled={pending} aria-busy={pending || undefined}>
        {pending ? messages.pending : messages.sendResetLink}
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
      <label className="field">
        <span className="field-label">{messages.newPassword}</span>
        <input className="input" type="password" name="password" autoComplete="new-password" minLength={8} placeholder="••••••••" data-placeholder-tone="muted" aria-invalid={invalid || undefined} required />
      </label>
      <label className="field">
        <span className="field-label">{messages.confirmPassword}</span>
        <input className="input" type="password" name="confirmPassword" autoComplete="new-password" minLength={8} placeholder="••••••••" data-placeholder-tone="muted" aria-invalid={invalid || undefined} required />
      </label>
      <button className="btn primary block" type="submit" disabled={pending} aria-busy={pending || undefined}>
        {pending ? messages.pending : messages.savePassword}
      </button>
    </form>
  );
}
