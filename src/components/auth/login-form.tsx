"use client";

import Link from "next/link";
import { Fragment, useActionState, useEffect, useRef, useState, type FormEvent } from "react";
import { authFormFields } from "@/data/auth-form-fields";
import { signIn } from "@/features/auth/actions";
import type { AuthErrorCode } from "@/features/auth/errors";
import { getLocalizedPath, type Locale } from "@/i18n/config";
import type { AuthFieldKey, Messages } from "@/i18n/types";
import { AuthNotice } from "./auth-notice";
import { PasswordInput } from "./password-input";
import { offerToSavePassword } from "./save-password";

type LoginFormProps = Readonly<{
  locale: Locale;
  messages: Messages["auth"];
  next?: string;
  initialError?: AuthErrorCode;
  /** The name kept on this device by an earlier "Remember me". */
  rememberedLogin?: string;
}>;

// The identifier field accepts a username, an email address, or a mobile number.
const inputTypes: Record<AuthFieldKey, string> = { email: "text", password: "password" };
const autocomplete: Record<AuthFieldKey, string> = { email: "username", password: "current-password" };
const placeholders: Record<AuthFieldKey, string | undefined> = { email: undefined, password: "••••••••" };

export function LoginForm({ locale, messages, next, initialError, rememberedLogin }: LoginFormProps) {
  const [state, action, pending] = useActionState(signIn, initialError ? { error: initialError } : undefined);
  const error = state?.error;
  // Kept in state because React resets the form after a failed attempt, which would clear the tick.
  const [remember, setRemember] = useState(Boolean(rememberedLogin));

  // What was sent with "Remember me". A failed attempt comes back as a new state and drops it; a successful one
  // redirects, so the form unmounts with it and the browser is asked to keep the password.
  const sent = useRef<{ id: string; password: string } | null>(null);
  useEffect(() => { sent.current = null; }, [state]);
  useEffect(() => () => {
    if (sent.current) offerToSavePassword(sent.current.id, sent.current.password);
    sent.current = null;
  }, []);
  function keepSent(event: FormEvent<HTMLFormElement>) {
    const data = new FormData(event.currentTarget);
    const id = String(data.get("email") ?? "").trim();
    const password = String(data.get("password") ?? "");
    sent.current = remember && id && password ? { id, password } : null;
  }

  return (
    <form className="form-stack" action={action} onSubmit={keepSent} aria-describedby={error ? "login-error" : undefined} noValidate>
      {error && <AuthNotice tone="danger" id="login-error">{messages.errors[error]}</AuthNotice>}
      <input type="hidden" name="locale" value={locale} />
      {next && <input type="hidden" name="next" value={next} />}
      {authFormFields.login.map((field) => (
        <Fragment key={field}>
          <div className="field">
            <label className="field-label" htmlFor={`login-${field}`}>{field === "email" ? messages.loginIdentifier : messages[field]}</label>
            {field === "password" ? (
              <PasswordInput
                id={`login-${field}`}
                className="input"
                name={field}
                autoComplete={autocomplete[field]}
                placeholder={placeholders[field] ?? messages.emailPlaceholder}
                data-placeholder-tone="muted"
                aria-invalid={error === "invalidCredentials" || error === "missingFields" || undefined}
                required
                showLabel={messages.showPassword}
                hideLabel={messages.hidePassword}
              />
            ) : (
              <input
                id={`login-${field}`}
                className="input"
                type={inputTypes[field]}
                name={field}
                autoComplete={autocomplete[field]}
                // Phone keyboards must not capitalize or "correct" an email.
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                defaultValue={state?.email ?? rememberedLogin}
                placeholder={messages.loginIdentifierPlaceholder}
                data-placeholder-tone="muted"
                aria-invalid={error === "invalidCredentials" || error === "missingFields" || error === "invalidEmail" || error === "invalidIdentifier" ? true : undefined}
                required
              />
            )}
          </div>
          {field === "password" && (
            <div className="auth-options">
              <label className="remember-me">
                <input type="checkbox" name="rememberMe" defaultChecked={remember} onChange={(event) => setRemember(event.target.checked)} />
                <span>{messages.rememberMe}</span>
              </label>
              <Link className="forgot-password-link" href={getLocalizedPath(locale, "forgot-password")}>
                {messages.forgotPassword}
              </Link>
            </div>
          )}
        </Fragment>
      ))}
      <button className="btn primary block" type="submit" disabled={pending} aria-busy={pending || undefined}>
        {pending ? messages.pending : messages.login.submit}
      </button>
    </form>
  );
}
