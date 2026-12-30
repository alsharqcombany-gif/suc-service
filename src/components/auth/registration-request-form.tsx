"use client";

import Link from "next/link";
import { useActionState, useRef, useState, type FormEvent } from "react";
import { keepForm } from "@/components/layout/keep-form";
import { REQUESTABLE_ROLES } from "@/features/auth/accounts";
import { submitRegistrationRequest } from "@/features/registration/actions";
import { TERMS_VERSION } from "@/features/terms/content";
import { getLocalizedPath, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { AuthNotice } from "./auth-notice";
import { PasswordInput } from "./password-input";

type RegistrationRequestFormProps = Readonly<{
  locale: Locale;
  messages: Messages;
}>;

const notSent = (form: FormData) => {
  const read = (name: string) => String(form.get(name) ?? "");
  return { error: "unavailable" as const, values: { fullName: read("fullName"), contact: read("contact"), requestedRole: read("requestedRole"), terms: read("terms") } };
};

/**
 * Public registration request. Nothing is created but the request: the account
 * exists only after Admin approval. The username (employee ID) is assigned by
 * the system. The contact (email or mobile number) is never verified. The
 * requested role is informational; Admin assigns the role. It cannot be sent
 * without agreement to the terms (user request 2026-12-30); the server checks.
 */
export function RegistrationRequestForm({ locale, messages }: RegistrationRequestFormProps) {
  const auth = messages.auth;
  const onboarding = messages.onboarding;
  const [state, action, pending] = useActionState(keepForm(submitRegistrationRequest, notSent), undefined);
  const error = state?.error;
  const values = state?.values;
  const missing = error === "missingFields";
  const noContact = error === "contactRequired";
  const badPassword = missing || error === "passwordTooShort" || error === "passwordTooLong" || error === "passwordMismatch" || error === "weakPassword";

  const terms = auth.registration.terms;
  const agree = useRef<HTMLInputElement>(null);
  const [notAgreed, setNotAgreed] = useState(false);

  /** Said here, before anything is sent: an answer from the server would empty the two password fields. */
  function checkTerms(event: FormEvent) {
    if (agree.current?.checked) return;
    event.preventDefault();
    setNotAgreed(true);
    agree.current?.focus();
  }

  return (
    <>
      <form className="form-stack" action={action} onSubmit={checkTerms} aria-label={auth.registration.title} noValidate>
        {error && <AuthNotice tone="danger">{auth.errors[error]}</AuthNotice>}
        <input type="hidden" name="locale" value={locale} />
        <label className="field">
          <span className="field-label">{auth.fullName}</span>
          <input className="input" type="text" name="fullName" autoComplete="name" maxLength={100} defaultValue={values?.fullName} placeholder={auth.fullNamePlaceholder} aria-invalid={missing || error === "invalidName" || undefined} required />
        </label>
        {/* One contact field: an email address or a mobile number (contact details only, never verified). */}
        <label className="field">
          <span className="field-label">{auth.emailOrPhone}</span>
          <input className="input" type="text" name="contact" autoComplete="email" maxLength={254} defaultValue={values?.contact} placeholder={auth.emailOrPhonePlaceholder} data-placeholder-tone="muted" aria-invalid={noContact || error === "invalidEmail" || error === "invalidPhone" || undefined} dir="ltr" required />
        </label>
        <div className="field">
          <label className="field-label" htmlFor="register-password">{auth.password}</label>
          <PasswordInput id="register-password" className="input" name="password" autoComplete="new-password" minLength={8} placeholder="••••••••" aria-invalid={badPassword || undefined} required showLabel={auth.showPassword} hideLabel={auth.hidePassword} />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="register-confirm-password">{auth.confirmPassword}</label>
          <PasswordInput id="register-confirm-password" className="input" name="confirmPassword" autoComplete="new-password" minLength={8} placeholder="••••••••" aria-invalid={badPassword || undefined} required showLabel={auth.showPassword} hideLabel={auth.hidePassword} />
        </div>
        <label className="field">
          <span className="field-label">{onboarding.requestedRole}</span>
          <select key={`role-${values?.requestedRole ?? ""}-${error ?? ""}`} className="input" name="requestedRole" defaultValue={values?.requestedRole ?? ""} aria-invalid={missing || error === "invalidRole" || undefined} required>
            <option value="" disabled>{onboarding.chooseRole}</option>
            {REQUESTABLE_ROLES.map((role) => (
              <option key={role} value={role}>{messages.navigation.roles[role]}</option>
            ))}
          </select>
        </label>
        <div className="terms-agree">
          {/* Only the box agrees; the words open the terms (user request 2026-12-30), in a tab of their own: nothing typed here is lost. */}
          <label className="terms-box"><input key={`terms-${values?.terms ?? ""}-${error ?? ""}`} ref={agree} id="register-terms" type="checkbox" name="terms" value={TERMS_VERSION} defaultChecked={values?.terms === TERMS_VERSION} onChange={() => setNotAgreed(false)} aria-labelledby="register-terms-link" aria-invalid={notAgreed || error === "termsRequired" || undefined} aria-describedby={notAgreed ? "register-terms-missing" : undefined} required /></label>
          <a id="register-terms-link" href={getLocalizedPath(locale, "terms")} target="_blank" rel="noopener">{terms.agree}</a>
          {notAgreed ? <p className="terms-missing" id="register-terms-missing" role="alert">{auth.errors.termsRequired}</p> : null}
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
