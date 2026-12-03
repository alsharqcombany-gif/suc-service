import Link from "next/link";
import { notFound } from "next/navigation";
import { AuthNotice } from "@/components/auth/auth-notice";
import { AuthScreen } from "@/components/auth/auth-screen";
import { NewPasswordForm } from "@/components/auth/password-forms";
import { getCurrentUser } from "@/features/auth/session";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";

/**
 * Reached from the recovery email via /auth/confirm, which establishes a
 * short-lived session. Without a session the link is invalid or expired.
 */
export default async function ResetPasswordPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const [messages, user] = await Promise.all([getMessages(localeParam), getCurrentUser()]);
  const auth = messages.auth;

  return (
    <AuthScreen
      locale={localeParam}
      messages={messages}
      path="reset-password"
      title={auth.resetTitle}
      description={auth.resetDescription}
      cardClassName="password-help-card"
    >
      {user ? (
        <NewPasswordForm locale={localeParam} messages={auth} />
      ) : (
        <>
          <AuthNotice tone="danger">{auth.errors.linkInvalid}</AuthNotice>
          <p className="auth-switch">
            <Link href={getLocalizedPath(localeParam, "forgot-password")}>{auth.requestNewLink}</Link>
          </p>
        </>
      )}
      <p className="auth-switch">
        <Link className="auth-back-link" href={getLocalizedPath(localeParam, "login")}>
          {auth.backToLogin}
        </Link>
      </p>
    </AuthScreen>
  );
}
