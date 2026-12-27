import Link from "next/link";
import { notFound } from "next/navigation";
import { AuthScreen } from "@/components/auth/auth-screen";
import { RecoveryAccountForm, RecoveryCodeForm } from "@/components/auth/password-forms";
import { recoveryAccount, recoveryRequestWait } from "@/features/auth/recovery-server";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";

/**
 * Forgot password, in two steps on one page (user decision 2026-12-27): who asks, then the one-time code an Admin or the
 * Developer sends them. The only way to a new password; there is no reset email.
 */
export default async function ForgotPasswordPage({ params }: PageProps<"/[locale]/forgot-password">) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const [messages, account, wait] = await Promise.all([getMessages(localeParam), recoveryAccount(), recoveryRequestWait()]);
  const auth = messages.auth;

  return (
    <AuthScreen
      locale={localeParam}
      messages={messages}
      title={account ? auth.recovery.codeTitle : auth.passwordHelpTitle}
      description={account ? auth.recovery.codeDescription : auth.recovery.description}
      cardClassName="password-help-card"
    >
      {account ? <RecoveryCodeForm locale={localeParam} messages={auth} account={account} wait={wait} /> : <RecoveryAccountForm locale={localeParam} messages={auth} wait={wait} />}
      <p className="auth-switch">
        <Link className="auth-back-link" href={getLocalizedPath(localeParam, "login")}>
          {auth.backToLogin}
        </Link>
      </p>
    </AuthScreen>
  );
}
