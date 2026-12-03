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

const inputTypes: Record<AuthFieldKey, string> = { email: "email", password: "password" };
const autocomplete: Record<AuthFieldKey, string> = { email: "email", password: "current-password" };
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
            <label className="field-label" htmlFor={`login-${field}`}>{messages[field]}</label>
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
                defaultValue={state?.email}
                placeholder={messages.emailPlaceholder}
                data-placeholder-tone="muted"
                aria-invalid={error === "invalidCredentials" || error === "missingFields" || error === "invalidEmail" ? true : undefined}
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
