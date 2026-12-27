import Link from "next/link";
import { notFound } from "next/navigation";
import { AuthNotice } from "@/components/auth/auth-notice";
import { AuthScreen } from "@/components/auth/auth-screen";
import { NewPasswordForm } from "@/components/auth/password-forms";
import { cookies } from "next/headers";
import { RECOVERY_COOKIE } from "@/features/auth/recovery";
import { deviceRecovery } from "@/features/auth/recovery-server";
import { getCurrentUser } from "@/features/auth/session";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";

/**
 * Reached with a right recovery code (a ticket cookie on this device), or from an invitation link via /auth/confirm,
 * which establishes a session. Without either there is nothing to set, and the person needs a code.
 */
export default async function ResetPasswordPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const [messages, user, recovery, store] = await Promise.all([getMessages(localeParam), getCurrentUser().catch(() => null), deviceRecovery().catch(() => false), cookies()]);
  // A code was accepted here, but its minutes are over: say so, and never fall back to another session's account.
  const recoveryOver = !recovery && store.has(RECOVERY_COOKIE);
  const auth = messages.auth;

  return (
    <AuthScreen
      locale={localeParam}
      messages={messages}
      title={auth.resetTitle}
      description={auth.resetDescription}
      cardClassName="password-help-card"
    >
      {recovery || (user && !recoveryOver) ? (
        <NewPasswordForm locale={localeParam} messages={auth} />
      ) : (
        <>
          <AuthNotice tone="danger">{auth.errors.recoveryExpired}</AuthNotice>
          <p className="auth-switch">
            <Link href={getLocalizedPath(localeParam, "forgot-password")}>{auth.recovery.askAgain}</Link>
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
