import Link from "next/link";
import { notFound } from "next/navigation";
import { AuthScreen } from "@/components/auth/auth-screen";
import { RecoveryCodeForm } from "@/components/auth/password-forms";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";

/** Forgot password: the one-time code from technical support, the only way (user decision 2026-12-26; no reset email). */
export default async function ForgotPasswordPage({ params }: PageProps<"/[locale]/forgot-password">) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const messages = await getMessages(localeParam);
  const auth = messages.auth;

  return (
    <AuthScreen
      locale={localeParam}
      messages={messages}
      title={auth.passwordHelpTitle}
      description={auth.recovery.description}
      cardClassName="password-help-card"
    >
      <RecoveryCodeForm locale={localeParam} messages={auth} />
      <p className="auth-switch">
        <Link className="auth-back-link" href={getLocalizedPath(localeParam, "login")}>
          {auth.backToLogin}
        </Link>
      </p>
    </AuthScreen>
  );
}
