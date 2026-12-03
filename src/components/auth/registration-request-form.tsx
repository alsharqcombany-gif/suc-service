"use client";

import Link from "next/link";
import { useActionState } from "react";
import { requestAccount } from "@/features/auth/account-request-actions";
import { REQUESTABLE_ROLES } from "@/features/auth/accounts";
import { getLocalizedPath, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { AuthNotice } from "./auth-notice";
import { PasswordInput } from "./password-input";

type RegistrationRequestFormProps = Readonly<{
  locale: Locale;
  messages: Messages;
}>;

const PASSWORD_ERRORS = new Set(["passwordTooShort", "passwordMismatch", "weakPassword"]);

export function RegistrationRequestForm({ locale, messages }: RegistrationRequestFormProps) {
  const auth = messages.auth;
  const onboarding = messages.onboarding;
  const [state, action, pending] = useActionState(requestAccount, undefined);
  const error = state?.error;
  const values = state?.values;
  const missing = error === "missingFields";

  return (
    <>
      <form className="form-stack" action={action} aria-label={auth.registration.title} noValidate>
        {error && <AuthNotice tone="danger">{auth.errors[error]}</AuthNotice>}
        <input type="hidden" name="locale" value={locale} />
        <label className="field">
          <span className="field-label">{auth.fullName}</span>
          <input className="input" type="text" name="fullName" autoComplete="name" maxLength={100} defaultValue={values?.fullName} placeholder={auth.fullNamePlaceholder} aria-invalid={missing || error === "invalidName" || undefined} required />
        </label>
        <label className="field">
          <span className="field-label">{auth.email}</span>
          <input className="input" type="email" name="email" autoComplete="email" defaultValue={values?.email} placeholder={auth.emailPlaceholder} aria-invalid={missing || error === "invalidEmail" || undefined} required />
        </label>
        <label className="field">
          <span className="field-label">{onboarding.requestedRole}</span>
          <select key={`role-${values?.requestedRole ?? ""}-${error ?? ""}`} className="input" name="requestedRole" defaultValue={values?.requestedRole ?? ""} aria-invalid={missing || error === "invalidRole" || undefined} required>
            <option value="" disabled>{onboarding.chooseRole}</option>
            {REQUESTABLE_ROLES.map((role) => (
              <option key={role} value={role}>{messages.navigation.roles[role]}</option>
            ))}
          </select>
        </label>
        <div className="field">
          <label className="field-label" htmlFor="register-password">{auth.password}</label>
          <PasswordInput id="register-password" className="input" name="password" autoComplete="new-password" minLength={8} placeholder="••••••••" aria-invalid={missing || (error && PASSWORD_ERRORS.has(error)) || undefined} required showLabel={auth.showPassword} hideLabel={auth.hidePassword} />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="register-confirm-password">{auth.confirmPassword}</label>
          <PasswordInput id="register-confirm-password" className="input" name="confirmPassword" autoComplete="new-password" minLength={8} placeholder="••••••••" aria-invalid={missing || error === "passwordMismatch" || undefined} required showLabel={auth.showPassword} hideLabel={auth.hidePassword} />
        </div>
        <button className="btn primary block" type="submit" disabled={pending} aria-busy={pending || undefined}>
          {pending ? auth.pending : auth.registration.submit}
        </button>
      </form>
      <p className="auth-switch">
        <Link href={getLocalizedPath(locale, "login")}>{auth.registration.backToLogin}</Link>
      </p>
    </>
  );
}
