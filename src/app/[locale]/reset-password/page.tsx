import Link from "next/link";
import { notFound } from "next/navigation";
import { AuthNotice } from "@/components/auth/auth-notice";
import { AuthScreen } from "@/components/auth/auth-screen";
import { NewPasswordForm } from "@/components/auth/password-forms";
import { RecoveryWaiting } from "@/components/auth/recovery-waiting";
import { cookies } from "next/headers";
import { RECOVERY_COOKIE } from "@/features/auth/recovery";
import { deviceRecovery } from "@/features/auth/recovery-server";
import { getCurrentUser } from "@/features/auth/session";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";

/**
 * Reached with the Developer's recovery code (a ticket cookie on this device,
 * 2026-12-24): first the number for the Admin who confirms, then the form; or from the recovery email via /auth/confirm, which establishes a
 * short-lived session. Without either, the code or link is invalid or expired.
 */
export default async function ResetPasswordPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const [messages, user, recovery, store] = await Promise.all([getMessages(localeParam), getCurrentUser().catch(() => null), deviceRecovery().catch(() => null), cookies()]);
  // A code was accepted here, but its minutes are over: say so, and never fall back to another session's account.
  const recoveryOver = !recovery && store.has(RECOVERY_COOKIE);
  const auth = messages.auth;

  return (
    <AuthScreen
      locale={localeParam}
      messages={messages}
     
      title={recovery?.state === "waiting" ? auth.recovery.waitTitle : auth.resetTitle}
      description={recovery?.state === "waiting" ? auth.recovery.waitDescription : auth.resetDescription}
      cardClassName="password-help-card"
    >
      {recovery?.state === "waiting" ? (
        <RecoveryWaiting locale={localeParam} messages={auth} number={recovery.number} seconds={recovery.seconds} />
      ) : recovery || (user && !recoveryOver) ? (
        <NewPasswordForm locale={localeParam} messages={auth} />
      ) : (
        <>
          <AuthNotice tone="danger">{recoveryOver ? auth.errors.recoveryExpired : auth.errors.linkInvalid}</AuthNotice>
          <p className="auth-switch">
            <Link href={`${getLocalizedPath(localeParam, "forgot-password")}${recoveryOver ? "?by=code" : ""}`}>{recoveryOver ? auth.recovery.again : auth.requestNewLink}</Link>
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
