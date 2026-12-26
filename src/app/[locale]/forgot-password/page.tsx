import Link from "next/link";
import { notFound } from "next/navigation";
import { AuthNotice } from "@/components/auth/auth-notice";
import { AuthScreen } from "@/components/auth/auth-screen";
import { PasswordResetRequestForm, RecoveryCodeForm } from "@/components/auth/password-forms";
import { isAuthErrorCode } from "@/features/auth/errors";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";

/**
 * Forgot password: the reset email (user request 2026-12-26). Accounts without an email address use the one-time
 * code from the Developer instead (2026-12-24), on this page with `?by=code`.
 */
export default async function ForgotPasswordPage({ params, searchParams }: PageProps<"/[locale]/forgot-password">) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const query = await searchParams;
  const byCode = query.by === "code";
  const messages = await getMessages(localeParam);
  const auth = messages.auth;
  const path = getLocalizedPath(localeParam, "forgot-password");

  return (
    <AuthScreen
      locale={localeParam}
      messages={messages}
      title={byCode ? auth.recovery.title : auth.passwordHelpTitle}
      description={byCode ? auth.recovery.description : auth.passwordHelpDescription}
      cardClassName="password-help-card"
    >
      {isAuthErrorCode(query.error) ? <AuthNotice tone="danger">{auth.errors[query.error]}</AuthNotice> : null}
      {byCode ? <RecoveryCodeForm locale={localeParam} messages={auth} /> : <PasswordResetRequestForm locale={localeParam} messages={auth} />}
      <p className="auth-switch">
        <Link className="auth-back-link" href={getLocalizedPath(localeParam, "login")}>
          {auth.backToLogin}
        </Link>
      </p>
      <p className="auth-switch auth-other-way">
        <Link href={byCode ? path : `${path}?by=code`}>{byCode ? auth.recovery.backToEmail : auth.recovery.link}</Link>
      </p>
    </AuthScreen>
  );
}
