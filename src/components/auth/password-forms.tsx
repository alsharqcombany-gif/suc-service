"use client";

import { useActionState } from "react";
import { requestPasswordReset, updatePassword } from "@/features/auth/actions";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { AuthNotice } from "./auth-notice";

type FormProps = Readonly<{ locale: Locale; messages: Messages["auth"] }>;

export function PasswordResetRequestForm({ locale, messages }: FormProps) {
  const [state, action, pending] = useActionState(requestPasswordReset, undefined);
  const error = state?.error;

  if (state?.status === "sent") return <AuthNotice tone="success">{messages.resetLinkSent}</AuthNotice>;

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
  const invalid = error === "missingFields" || error === "passwordTooShort" || error === "passwordMismatch" || error === "weakPassword" || error === "samePassword";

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
