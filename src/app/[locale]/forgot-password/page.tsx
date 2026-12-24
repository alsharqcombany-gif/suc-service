import Link from "next/link";
import { notFound } from "next/navigation";
import { AuthScreen } from "@/components/auth/auth-screen";
import { PasswordResetRequestForm, RecoveryCodeForm } from "@/components/auth/password-forms";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";

export default async function ForgotPasswordPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const messages = await getMessages(localeParam);
  const auth = messages.auth;

  return (
    <AuthScreen
      locale={localeParam}
      messages={messages}
     
      title={auth.passwordHelpTitle}
      description={auth.passwordHelpDescription}
      cardClassName="password-help-card"
    >
      <RecoveryCodeForm locale={localeParam} messages={auth} />
      <details className="auth-more">
        <summary>{auth.recovery.byEmail}</summary>
        <p>{auth.recovery.byEmailHint}</p>
        <PasswordResetRequestForm locale={localeParam} messages={auth} />
      </details>
      <p className="auth-switch">
        <Link className="auth-back-link" href={getLocalizedPath(localeParam, "login")}>
          {auth.backToLogin}
        </Link>
      </p>
    </AuthScreen>
  );
}
