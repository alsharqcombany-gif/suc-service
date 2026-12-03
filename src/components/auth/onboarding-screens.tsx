import Link from "next/link";
import { AuthScreen } from "@/components/auth/auth-screen";
import { AuthNotice } from "@/components/auth/auth-notice";
import type { AccountProfile } from "@/features/auth/profile";
import { getLocalizedPath, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { SystemRoleKey } from "@/lib/roles";
import { getRoleHomePath, loginPath } from "@/features/auth/routes";
import { AccountProfileForm } from "./account-profile-form";

type OnboardingScreenProps = Readonly<{ locale: Locale; messages: Messages }>;

export function RegistrationPendingScreen({ locale, messages }: OnboardingScreenProps) {
  const copy = messages.onboarding;
  const auth = messages.auth;
  const profilePath = getLocalizedPath(locale, "account-profile");

  return (
    <AuthScreen
      locale={locale}
      messages={messages}
      path="register-pending"
      title={copy.pendingTitle}
      description={copy.pendingDescription}
    >
      <p className="notice tone-info" role="note">{auth.registration.note}</p>
      <div className="form-actions">
        <Link className="btn primary" href={loginPath(locale, { next: profilePath })}>{auth.login.submit}</Link>
        <Link className="btn secondary" href={getLocalizedPath(locale, "register")}>{copy.backToRegister}</Link>
      </div>
    </AuthScreen>
  );
}

type AccountProfileScreenProps = OnboardingScreenProps & Readonly<{ role: SystemRoleKey; profile: AccountProfile | null }>;

export function AccountProfileScreen({ locale, messages, role, profile }: AccountProfileScreenProps) {
  const copy = messages.onboarding;
  const complete = profile !== null;

  return (
    <AuthScreen
      locale={locale}
      messages={messages}
      path="account-profile"
      title={complete ? copy.profileViewTitle : copy.profileTitle}
      description={complete ? copy.profileViewDescription : copy.profileDescription}
    >
      {complete ? (
        <>
          <dl className="account-profile-details" aria-label={copy.profileViewTitle}>
            <div><dt>{copy.age}</dt><dd>{profile.age}</dd></div>
            <div><dt>{copy.branch}</dt><dd>{profile.branch}</dd></div>
            <div><dt>{copy.shift}</dt><dd>{profile.shift}</dd></div>
            <div><dt>{copy.approvedTitle}</dt><dd>{messages.navigation.roles[role]}</dd></div>
          </dl>
          <div className="form-actions">
            <Link className="btn secondary block" href={getRoleHomePath(locale, role)}>{messages.dashboard.backToDashboard}</Link>
          </div>
        </>
      ) : (
        <>
          <AuthNotice tone="success">{`${copy.approvedTitle}: ${messages.navigation.roles[role]}`}</AuthNotice>
          <AccountProfileForm locale={locale} messages={messages} />
        </>
      )}
    </AuthScreen>
  );
}
