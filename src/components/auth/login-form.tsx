"use client";

import Link from "next/link";
import { Fragment, useActionState } from "react";
import { authFormFields } from "@/data/auth-form-fields";
import { signIn } from "@/features/auth/actions";
import type { AuthErrorCode } from "@/features/auth/errors";
import { getLocalizedPath, type Locale } from "@/i18n/config";
import type { AuthFieldKey, Messages } from "@/i18n/types";
import { AuthNotice } from "./auth-notice";
import { PasswordInput } from "./password-input";

type LoginFormProps = Readonly<{
  locale: Locale;
  messages: Messages["auth"];
  next?: string;
  initialError?: AuthErrorCode;
}>;

// The identifier field accepts a username, an email address, or a mobile number.
const inputTypes: Record<AuthFieldKey, string> = { email: "text", password: "password" };
const autocomplete: Record<AuthFieldKey, string> = { email: "username", password: "current-password" };
const placeholders: Record<AuthFieldKey, string | undefined> = { email: undefined, password: "••••••••" };

export function LoginForm({ locale, messages, next, initialError }: LoginFormProps) {
  const [state, action, pending] = useActionState(signIn, initialError ? { error: initialError } : undefined);
  const error = state?.error;

  return (
    <form className="form-stack" action={action} aria-describedby={error ? "login-error" : undefined} noValidate>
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
                defaultValue={state?.email}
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
                <input type="checkbox" name="rememberMe" />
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
