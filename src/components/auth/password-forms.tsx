"use client";

import { useActionState, useEffect, useState } from "react";
import { keepForm } from "@/components/layout/keep-form";
import { updatePassword } from "@/features/auth/actions";
import { askRecoveryCode, repeatRecoveryRequest, restartRecovery, submitRecoveryCode } from "@/features/auth/recovery-actions";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { AuthNotice } from "./auth-notice";
import { PasswordInput } from "./password-input";

type FormProps = Readonly<{ locale: Locale; messages: Messages["auth"] }>;

/** Seconds left of `seconds`, counted on this device from when the page said so (a wrong clock never shows a wrong time). */
function useSecondsLeft(seconds: number): number {
  const [left, setLeft] = useState(seconds);
  const [given, setGiven] = useState(seconds);
  // The page was told anew, for example after the third request.
  if (given !== seconds) {
    setGiven(seconds);
    setLeft(seconds);
  }
  useEffect(() => {
    if (seconds <= 0) return;
    const until = Date.now() + seconds * 1000;
    const timer = window.setInterval(() => setLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000))), 1000);
    return () => window.clearInterval(timer);
  }, [seconds]);
  return left;
}

function waitText(template: string, seconds: number, locale: Locale): string {
  const digits = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2 });
  return template.replace("{time}", `${digits.format(Math.floor(seconds / 60))}:${digits.format(seconds % 60)}`);
}

/** First step of "forgot password": who asks. The Admins are told if the account exists. */
export function RecoveryAccountForm({ locale, messages, wait }: FormProps & Readonly<{ /** Seconds until this device may ask again. */ wait: number }>) {
  const [state, action, pending] = useActionState(keepForm(askRecoveryCode, () => ({ error: "unavailable" as const })), undefined);
  const left = useSecondsLeft(wait);
  const error = state?.error;

  return (
    <form className="form-stack" action={action} noValidate>
      {left > 0 ? <p className="notice tone-danger">{waitText(messages.recovery.wait, left, locale)}</p> : error && <AuthNotice tone="danger">{messages.errors[error]}</AuthNotice>}
      <input type="hidden" name="locale" value={locale} />
      <label className="field">
        <span className="field-label">{messages.loginIdentifier}</span>
        <input className="input" type="text" name="identifier" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={254}
          defaultValue={state?.email} placeholder={messages.loginIdentifierPlaceholder} data-placeholder-tone="muted" aria-invalid={error === "missingFields" || undefined} required />
      </label>
      <button className="btn primary block" type="submit" disabled={pending || left > 0} aria-busy={pending || undefined}>
        {pending ? messages.pending : messages.recovery.request}
      </button>
    </form>
  );
}

/** Second step: the one-time code an Admin or the Developer sent. `account` is what the person typed in the first step. */
export function RecoveryCodeForm({ locale, messages, account, wait }: FormProps & Readonly<{ account: string; wait: number }>) {
  const [state, action, pending] = useActionState(keepForm(submitRecoveryCode, () => ({ error: "unavailable" as const })), undefined);
  const [repeated, repeat, repeating] = useActionState(keepForm(repeatRecoveryRequest, () => ({ sent: false as const, error: "unavailable" as const })), undefined);
  const left = useSecondsLeft(wait);
  const error = state?.error;
  const copy = messages.recovery;

  return (
    <>
      {/* A form of its own: Enter in the code field must send the code. */}
      <form className="recovery-account" action={restartRecovery}>
        <input type="hidden" name="locale" value={locale} />
        <span>{copy.account}</span> <bdi>{account}</bdi>
        {/* While this device must wait, it stays on this step: the code may still arrive. */}
        {left > 0 ? null : <button type="submit" className="recovery-link">{copy.changeAccount}</button>}
      </form>
      <form className="form-stack" action={action} noValidate>
        {error && <AuthNotice tone="danger">{messages.errors[error]}</AuthNotice>}
        <input type="hidden" name="locale" value={locale} />
        <label className="field">
          <span className="field-label">{copy.code}</span>
          <input className="input recovery-code-input" type="text" name="code" dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={20} autoFocus
            placeholder={copy.codePlaceholder} data-placeholder-tone="muted" aria-describedby="recovery-code-hint" aria-invalid={error === "recoveryCodeInvalid" || error === "missingFields" || undefined} required />
          <small className="field-hint" id="recovery-code-hint">{copy.codeHint}</small>
        </label>
        <button className="btn primary block" type="submit" disabled={pending} aria-busy={pending || undefined}>
          {pending ? messages.pending : copy.submit}
        </button>
      </form>
      <form className="recovery-restart" action={repeat}>
        <input type="hidden" name="locale" value={locale} />
        {repeated && !repeating ? <p className={`notice ${repeated.sent ? "tone-success" : "tone-danger"}`} role="status">{repeated.sent ? copy.sentAgain : messages.errors[repeated.error]}</p> : null}
        {left > 0 ? <p>{waitText(copy.wait, left, locale)}</p>
          : <p>{copy.noCode} <button type="submit" className="recovery-link" disabled={repeating} aria-busy={repeating || undefined}>{repeating ? messages.pending : copy.again}</button></p>}
      </form>
    </>
  );
}

export function NewPasswordForm({ locale, messages }: FormProps) {
  const [state, action, pending] = useActionState(keepForm(updatePassword, () => ({ error: "unavailable" as const })), undefined);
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
